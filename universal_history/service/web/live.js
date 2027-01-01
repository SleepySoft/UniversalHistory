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
  return following && !timeline.isDragging() && !document.querySelector(".dialog-overlay.open");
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

// After a gap we need a fresh index, but unchanged sources can keep their
// current geometry. Include filter-only differences (e.g. a tag edit).
function reconcileSnapshot(events, matches) {
  const old = new Map(allEvents.map(event => [event.uuid, event]));
  const before = new Set((filterEvents || []).map(event => event.uuid));
  const after = new Set((matches || []).map(event => event.uuid));
  const changes = new Map();
  for (const event of events) {
    const prior = old.get(event.uuid);
    if (!prior || prior.kind !== event.kind || prior.source !== event.source || prior.since !== event.since ||
        prior.until !== event.until || prior.time_text !== event.time_text || prior.abstract !== event.abstract ||
        JSON.stringify(prior.temporal) !== JSON.stringify(event.temporal) ||
        JSON.stringify(prior.locations) !== JSON.stringify(event.locations) ||
        JSON.stringify(prior.place_ids) !== JSON.stringify(event.place_ids) ||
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
  // A deleted or moved record may have no projected item in the current window.
  const affected = new Set(threads.filter(t => t.geo || t.events.some(e => changes.has(e.uuid)) ||
    (t.custom ? matches?.size : [...changes.values()].some(e => e && threadGroups.accepts(t,e)))));
  patchRecords(allEvents, changes, () => true);
  // Rebuild the source list only when a file gains or loses its last timeline record.
  if (entitySources.size || [...changes.values()].some(e => !e || isEntity(e))) {
    const next = entityFiles(allEvents);
    if (next.size !== entitySources.size || [...next].some(source => !entitySources.has(source))) {
      reload().catch(error => setStatus(localError(error)));
    }
  }
  if (filterEvents) patchRecords(filterEvents, changes, e => matches.has(e.uuid));
  geography.patch(changes);
  for (const thread of threads) {
    if (thread.geo) patchRecords(thread.events,changes,e => geography.matches(e,thread.geo));
    if (!thread.custom) patchRecords(thread.events, changes, e => threadGroups.accepts(thread,e));
    thread.eventCount = thread.events.length;
  }
  const batch = [];
  for (const t of affected) {
    const updated = [], removed = [];
    for (const [id,record] of changes) {
      if (record && (t.geo ? geography.matches(record,t.geo) : t.custom ? matches.has(id) : threadGroups.accepts(t,record))) updated.push(record);
      else removed.push(id);
    }
    batch.push({threadId:t.source, updated, removed});
  }
  if (batch.length) timeline.applyChanges(batch);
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
  if (editorDirty || editor.classList.contains("writing") || !["details", "content"].includes(tab)) return;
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
  const index = event && {uuid:id, source:event.source, abstract:event.abstract, kind:event.labels?.kind?.[0],
    since:event.since, until:event.until, temporal:event.temporal, locations:event.labels?.location, place_ids:event.labels?.place_ids, part_of:event.labels?.part_of, time_text:event.labels?.time?.[0]};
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
