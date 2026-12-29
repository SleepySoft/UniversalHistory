"use strict";

const liveToggle = document.getElementById("live-toggle");
let following = true, needsSnapshot = false, applyingChanges = false;
let refreshTimer = null;
// Last state per UUID wins, including a deletion followed by a recreation.
const pending = new Map();

function scheduleChanges(delay = 120) {
  if (!following || applyingChanges || refreshTimer !== null) return;
  refreshTimer = setTimeout(flushChanges, delay);
}
function queueChange(change) {
  if (change.type === "event_removed") {
    pending.set(change.uuid, null);
  } else if (["event_added", "event_updated"].includes(change.type) && owners.has(change.event.source)) {
    pending.set(change.event.uuid, change.event);
  } else {
    // Initial handshake, reconnect, source replacement or a server queue gap.
    needsSnapshot = true;
  }
  if (pending.size > 500) needsSnapshot = true;
  if (needsSnapshot) pending.clear();
  if (!following) {
    liveToggle.textContent = "Resume · updates pending";
    return;
  }
  scheduleChanges();
}
function canRefresh() {
  return following && !dragStart && !document.querySelector(".dialog-overlay.open");
}

// Keep label matching on the server, requesting only affected records.
async function matchingIds(filter, changes) {
  const matches = new Set();
  const ids = Array.from(changes.keys()).filter(id => changes.get(id));
  for (let i = 0; i < ids.length; i += 64) {
    const url = new URL(filter, location.href);
    for (const id of ids.slice(i, i + 64)) url.searchParams.append("uuid", id);
    for (const item of await api(url)) matches.add(item.uuid);
  }
  return matches;
}

function patchRecords(records, changes, accepts) {
  const unseen = new Set(changes.keys());
  let write = 0;
  for (const record of records) {
    if (!unseen.delete(record.uuid)) records[write++] = record;
    else {
      const next = changes.get(record.uuid);
      if (next && accepts(next)) records[write++] = next;
    }
  }
  records.length = write;
  for (const id of unseen) {
    const next = changes.get(id);
    if (next && accepts(next)) records.push(next);
  }
}

// Pin unchanged items, including their track. Fit moved/new items into gaps
// without repacking neighbours or rebuilding the axis and thread dividers.
function patchGeometry(changes, matches) {
  const dirty = [];
  const waiting = new Map();
  for (const band of bands) {
    const events = new Map();
    for (const [id, event] of changes) {
      if (event?.since == null) continue;
      if (band.thread.custom ? matches.has(id) : event.source === band.thread.source) events.set(id, event);
    }
    waiting.set(band.thread, events);
  }
  layoutItems = layoutItems.filter(item => {
    const id = item.event.uuid;
    if (!changes.has(id)) return true;
    const events = waiting.get(item.thread);
    const next = events?.get(id);
    if (next && next.since === item.event.since && next.until === item.event.until) {
      if (next.abstract !== item.event.abstract) dirty.push(item);
      item.event = next;
      events.delete(id);
      return true;
    }
    dirty.push(item);
    return false;
  });
  for (const band of bands) {
    const events = waiting.get(band.thread);
    if (!events.size) continue;
    const tracks = Array.from({ length: trackCapacity(band.bandSize) }, () => []);
    for (const item of layoutItems) {
      if (item.thread === band.thread) tracks[item.track].push(item);
    }
    for (const event of events.values()) {
      const span = eventSpan(event);
      const end = Math.max(span.t1, span.t0 + 12);
      let track = tracks.findIndex(row => row.every(item =>
        end <= item.t0 || span.t0 >= Math.max(item.t1, item.t0 + 12)));
      if (track < 0) track = tracks.length - 1;
      const item = placeItem(event, band, track, span);
      tracks[track].push(item);
      layoutItems.push(item);
      dirty.push(item);
    }
  }
  repaintChanges(dirty);
}

function repaintChanges(items) {
  // A point's connector can cross other threads. Clip by time, including
  // both old and new positions, so the underlying grid is restored too.
  const length = axisLength();
  const ranges = items.map(item => [
    Math.max(0, Math.floor(item.t0) - 6),
    Math.min(length, Math.ceil(Math.max(item.t1, item.t0 + 12)) + 6)
  ]).filter(([lo, hi]) => lo < hi).sort((a, b) => a[0] - b[0]);
  if (!ranges.length) return;
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  ctx.save();
  try {
    ctx.beginPath();
    for (const [lo, hi] of merged) {
      if (viewState.orientation === "horizontal") ctx.rect(lo, 0, hi - lo, crossLength());
      else ctx.rect(0, lo, crossLength(), hi - lo);
    }
    ctx.clip();
    draw(merged);
  } finally { ctx.restore(); }
  if (!guides.hidden && lastTipPosition) showTips(lastTipPosition);
}

// After a gap we need a fresh index, but unchanged sources can keep their
// current geometry. Include filter-only differences (e.g. a tag edit).
function reconcileSnapshot(events, matches) {
  const old = new Map(allEvents.map(event => [event.uuid, event]));
  const before = new Set((filterEvents || []).map(event => event.uuid));
  const after = new Set((matches || []).map(event => event.uuid));
  const changes = new Map();
  for (const event of events) {
    const prior = old.get(event.uuid);
    if (!prior || prior.source !== event.source || prior.since !== event.since ||
        prior.until !== event.until || prior.abstract !== event.abstract ||
        before.has(event.uuid) !== after.has(event.uuid) || selected?.uuid === event.uuid) {
      changes.set(event.uuid, event);
    }
    old.delete(event.uuid);
  }
  for (const id of old.keys()) changes.set(id, null);
  if (changes.size) patchWorkspace(changes, after);
  else setStatus(`Live · ${allEvents.length} events`);
}

function patchWorkspace(changes, matches) {
  patchRecords(allEvents, changes, () => true);
  if (filterEvents) patchRecords(filterEvents, changes, e => matches.has(e.uuid));
  for (const thread of threads) {
    if (!thread.custom) patchRecords(thread.events, changes, e => e.source === thread.source);
    thread.eventCount = thread.events.length;
  }
  patchGeometry(changes, matches);
  if (editor.classList.contains("open")) {
    if (document.activeElement.id !== "ed-record") refreshRecordList();
    if (selected && changes.has(selected.uuid)) refreshSelection(changes.get(selected.uuid));
  }
  setStatus(`${changes.size} updated · ${allEvents.length} events`);
}

async function refreshSelection(next) {
  const current = selected, version = selectionVersion, tab = editorTab;
  const message = document.getElementById("editor-error");
  if (!next) {
    message.textContent = "This event was deleted. The open copy is preserved.";
    document.getElementById("ed-delete").disabled = true;
    return;
  }
  if (editorDirty || !["details", "content"].includes(tab)) return;
  try {
    const event = await api(`/api/events/${encodeURIComponent(next.uuid)}${tab === "details" ? "?summary=true" : ""}`);
    if (current !== selected || version !== selectionVersion || editorDirty || editorTab !== tab ||
        !allEvents.includes(next)) return;
    const page = document.getElementById("page-" + tab);
    const scroll = page.scrollTop;
    selected = event;
    message.textContent = "";
    document.getElementById("ed-delete").disabled = !owners.get(event.source);
    renderDetails(event);
    document.getElementById("editor-title").textContent = event.abstract || "Event";
    page.scrollTop = scroll;
  } catch (error) { setStatus(error.message); }
}

// Local writes are already committed. Reflect them even if Live is paused.
async function applyLocalChange(id, event) {
  const index = event && {uuid:id, source:event.source, abstract:event.abstract,
    since:event.since, until:event.until};
  pending.delete(id);
  const changes = new Map([[id, index]]);
  const filter = activeFilter;
  try {
    const matches = filter ? await matchingIds(filter, changes) : null;
    if (filter === activeFilter) patchWorkspace(changes, matches);
    else queueChange({type:"resync"});
  } catch (error) {
    setStatus(`Saved. Sync failed: ${error.message}`);
    queueChange({type:"resync"});
  }
}

async function flushChanges() {
  refreshTimer = null;
  if (!following || applyingChanges) return;
  if (!canRefresh()) {
    scheduleChanges(180);
    return;
  }
  applyingChanges = true;
  const snapshot = needsSnapshot;
  const incoming = new Map(pending);
  pending.clear();
  needsSnapshot = false;
  try {
    if (snapshot) {
      if (!await reload(canRefresh)) needsSnapshot = true;
    } else if (incoming.size) {
      const filter = activeFilter, version = reloadVersion;
      const matches = filter ? await matchingIds(filter, incoming) : null;
      if (needsSnapshot) return;
      if (version !== reloadVersion || filter !== activeFilter || !canRefresh()) {
        for (const [id, event] of incoming) if (!pending.has(id)) pending.set(id, event);
        return;
      }
      for (const id of pending.keys()) incoming.delete(id);
      if (incoming.size) patchWorkspace(incoming, matches);
    }
  } catch (error) {
    needsSnapshot = true;
    setStatus(`Sync failed: ${error.message}`);
    refreshTimer = setTimeout(flushChanges, 2000);
  } finally {
    applyingChanges = false;
    if (needsSnapshot || pending.size) scheduleChanges();
  }
}
liveToggle.onclick = () => {
  following = !following;
  liveToggle.setAttribute("aria-pressed", following);
  liveToggle.textContent = following ? "Live" : "Resume updates";
  liveToggle.title = following ? "Pause incoming timeline updates" : "Catch up with the workspace";
  if (following && (pending.size || needsSnapshot)) scheduleChanges(0);
};
connectWs();
