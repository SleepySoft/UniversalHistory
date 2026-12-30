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
  if (change.type === "document_updated") {
    if (!following) {
      needsSnapshot = true;
      updateLiveButton();
    } else if (selected?.source === change.source && editorTab === "content" && !editorDirty) {
      renderDetails(selected);
      showDocumentContent(selected);
    }
    return;
  }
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
    liveToggle.textContent = tr("Resume · updates pending");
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

// Resolve only changed threads with the same planner as pan/zoom. Retain
// unchanged item objects so editing, hover and partial repaint agree.
function patchGeometry(changes, matches) {
  const affected = new Set(layoutItems.filter(i =>
    i.group ? i.group.some(e => changes.has(e.uuid)) : changes.has(i.event.uuid)
  ).map(i => i.thread));
  for (const thread of threads) {
    if (thread.custom ? matches?.size : [...changes.values()].some(e => e?.source === thread.source)) {
      affected.add(thread);
    }
  }
  const dirty = [], replacements = [];
  for (const band of bands) {
    if (!affected.has(band.thread)) continue;
    const old = new Map(layoutItems.filter(i => i.thread === band.thread).map(i => [TimelineLayout.key(i.event), i]));
    const hadPoints = trackPlans.get(band.thread.source)?.hasPoints;
    const oldName = band.nameWindow;
    layoutFiles.update(band.thread);
    const nextItems = layoutBand(band, true);
    if (oldName && (oldName[0] !== band.nameWindow[0] || oldName[1] !== band.nameWindow[1])) {
      for (const [t0,t1] of [oldName, band.nameWindow]) dirty.push({anchor:t0, t0, t1});
    }
    if (hadPoints !== trackPlans.get(band.thread.source).hasPoints) {
      dirty.push({anchor:0, t0:0, t1:axisLength()});
    }
    for (const item of nextItems) {
      const prev = old.get(TimelineLayout.key(item.event));
      old.delete(TimelineLayout.key(item.event));
      if (prev && !prev.group && !item.group && prev.track === item.track &&
          prev.t0 === item.t0 && prev.t1 === item.t1 && prev.point === item.point &&
          prev.dot === item.dot && JSON.stringify(prev.blocks) === JSON.stringify(item.blocks) &&
          JSON.stringify(prev.event.part) === JSON.stringify(item.event.part) &&
          prev.event.time_text === item.event.time_text && prev.event.abstract === item.event.abstract && prev.event.since === item.event.since &&
          prev.event.until === item.event.until) {
        prev.event = item.event;
        replacements.push(prev);
      } else {
        if (prev) dirty.push(prev);
        dirty.push(item);
        replacements.push(item);
      }
    }
    dirty.push(...old.values());
  }
  layoutItems = layoutItems.filter(i => !affected.has(i.thread)).concat(replacements);
  repaintChanges(dirty);
}

function repaintChanges(items) {
  // Clip the full cross-axis extent by time, including
  // both old and new positions, so the underlying grid is restored too.
  const length = axisLength();
  const ranges = items.map(itemBounds).map(([a,b]) => [
    Math.max(0, Math.floor(a)-12), Math.min(length, Math.ceil(b)+12)
  ]).filter(([lo, hi]) => lo < hi).sort((a, b) => a[0] - b[0]);
  if (!ranges.length) return;
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  // Single rectangular clips avoid differing anti-aliasing at shared paths.
  // Bound draw calls on large batches by spanning the affected intervals.
  const clips = merged.length <= 4 ? merged : [[merged[0][0], merged.at(-1)[1]]];
  for (const [lo, hi] of clips) {
    ctx.save();
    try {
      ctx.beginPath();
      if (viewState.orientation === "horizontal") ctx.rect(lo, 0, hi - lo, crossLength());
      else ctx.rect(0, lo, crossLength(), hi - lo);
      ctx.clip();
      draw([[lo, hi]]);
    } finally { ctx.restore(); }
  }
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
        prior.until !== event.until || prior.time_text !== event.time_text || prior.abstract !== event.abstract ||
        JSON.stringify(prior.temporal) !== JSON.stringify(event.temporal) ||
        JSON.stringify(prior.part_of) !== JSON.stringify(event.part_of) ||
        before.has(event.uuid) !== after.has(event.uuid) || selected?.uuid === event.uuid) {
      changes.set(event.uuid, event);
    }
    old.delete(event.uuid);
  }
  for (const id of old.keys()) changes.set(id, null);
  if (changes.size) patchWorkspace(changes, after);
  else setStatus(tr("Live · {count} events", {count:allEvents.length}));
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
  setStatus(tr("{updates} updated · {count} events", {updates:changes.size, count:allEvents.length}));
}

async function refreshSelection(next) {
  const current = selected, version = selectionVersion, tab = editorTab;
  const message = document.getElementById("editor-error");
  if (!next) {
    message.textContent = tr("This event was deleted. The open copy is preserved.");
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
    if (tab === "content") showDocumentContent(event);
    document.getElementById("editor-title").textContent = event.abstract || tr("Event");
    page.scrollTop = scroll;
  } catch (error) { setStatus(localError(error)); }
}

// Local writes are already committed. Reflect them even if Live is paused.
async function applyLocalChange(id, event) {
  const index = event && {uuid:id, source:event.source, abstract:event.abstract,
    since:event.since, until:event.until, temporal:event.temporal, part_of:event.labels?.part_of, time_text:event.labels?.time?.[0]};
  pending.delete(id);
  const changes = new Map([[id, index]]);
  const filter = activeFilter;
  try {
    const matches = filter ? await matchingIds(filter, changes) : null;
    if (filter === activeFilter) patchWorkspace(changes, matches);
    else queueChange({type:"resync"});
  } catch (error) {
    setStatus(tr("Saved. Sync failed: {error}", {error:localError(error)}));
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
    setStatus(tr("Sync failed: {error}", {error:localError(error)}));
    refreshTimer = setTimeout(flushChanges, 2000);
  } finally {
    applyingChanges = false;
    if (needsSnapshot || pending.size) scheduleChanges();
  }
}
liveToggle.onclick = () => {
  following = !following;
  updateLiveButton();
  if (following && (pending.size || needsSnapshot)) scheduleChanges(0);
};
function updateLiveButton() {
  liveToggle.setAttribute("aria-pressed", following);
  liveToggle.textContent = following ? tr("Live") : tr("Resume updates");
  liveToggle.title = following ? tr("Pause incoming timeline updates") : tr("Catch up with the workspace");
  if (!following && (pending.size || needsSnapshot)) liveToggle.textContent = tr("Resume · updates pending");
}
updateLiveButton();
document.addEventListener("languagechange", updateLiveButton);
connectWs();
