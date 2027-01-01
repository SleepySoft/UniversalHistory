"use strict";

// A merged id belongs to the view only. Event.source always names a real source.
const threadGroups = (() => {
  prefs.groups ??= [];
  const checked = new Set();
  const members = t => t.group?.members ?? [t.source];
  const writable = t => t.custom ? [] : members(t).filter(id => owners.get(id));
  const title = t => members(t).map(fileLabel).join(" + ");
  const accepts = (t, record) => t.group ? t.group.members.includes(record.source) : t.source === record.source;
  const mergeButton = document.getElementById("thread-merge");
  const splitButton = document.getElementById("thread-split");
  const defaults = document.getElementById("merge-default");
  // Keep track lists out of preferences, which are serialized on every pan.
  const layoutKey = id => STORAGE_KEY + ".layout." + id;
  function layout(id) {
    try { return JSON.parse(localStorage.getItem(layoutKey(id))); }
    catch { return null; }
  }
  function forget(group) {
    try { localStorage.removeItem(layoutKey(group.id)); } catch {}
    delete prefs.threadMeta[group.id];
    prefs.groups = prefs.groups.filter(g => g !== group);
  }

  function destination(t) {
    const ids = writable(t);
    if (ids.length === 1) return ids[0];
    return ids.includes(t.group?.destination) ? t.group.destination : "";
  }

  function options(select, t, settings) {
    const ids = writable(t);
    select.replaceChildren();
    if (ids.length !== 1) select.append(new Option(
      settings ? tr("Ask each time") : tr("Choose a destination file…"), ""));
    for (const id of ids) select.append(new Option(sourceDisplay(id), id));
    select.value = destination(t);
    select.disabled = ids.length < 2;
  }

  function build() {
    const sources = workspaceSources.filter(id => !entitySources.has(id) && threadMeta(id).visible !== false);
    const bySource = new Map(sources.map(id => [id, []]));
    for (const event of allEvents) bySource.get(event.source)?.push(event);
    const result = [];
    function add(source, events, group = null) {
      const {side, share, colorIdx, order} = threadMeta(source);
      result.push({source, events, group, eventCount:events.length, side, share, colorIdx, order, custom:false});
    }
    // Reopen a saved group only when every original file is present.
    for (const group of prefs.groups) {
      if (!group.members.every((id,i) => bySource.has(id) && owners.get(id) === group.paths[i])) continue;
      add(group.id, group.members.flatMap(id => bySource.get(id)), group);
      for (const id of group.members) bySource.delete(id);
    }
    for (const [id, events] of bySource) add(id, events);
    return result;
  }

  function refresh(selection) {
    checked.clear();
    managerSelection = selection;
    threads = [...build(), ...threads.filter(t => t.custom)].sort((a,b) => a.order - b.order);
    syncThreads();
    persist();
    renderThreadManager();
  }

  function merge(selected) {
    if (selected.length < 2) return;
    const anchor = selected.find(t => t.source === managerSelection) ?? selected[0];
    const ids = selected.flatMap(members);
    const id = "merged-" + crypto.randomUUID();
    for (const g of prefs.groups) if (g.members.some(key => ids.includes(key))) forget(g);
    prefs.groups.push({id, members:ids, paths:ids.map(key => owners.get(key)), destination:""});
    const {side, order, share, colorIdx} = anchor;
    Object.assign(threadMeta(id), {side, order, share, colorIdx});
    refresh(id);
  }
  mergeButton.onclick = () => merge(threads.filter(t => checked.has(t.source)));
  splitButton.onclick = () => {
    const group = prefs.groups.find(g => g.id === managerSelection);
    if (!group) return;
    forget(group);
    refresh(group.members[0]);
  };
  function remove(id) {
    checked.delete(id);
    const group = prefs.groups.find(g => g.id === id);
    if (!group) return;
    for (const source of group.members) threadMeta(source).visible = false;
    forget(group);
  }
  function checkbox(t) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = checked.has(t.source);
    input.setAttribute("aria-label", tr("Merge {file}", {file:title(t)}));
    input.onclick = event => event.stopPropagation();
    input.onchange = () => {
      if (input.checked) checked.add(t.source);
      else checked.delete(t.source);
      mergeButton.disabled = checked.size < 2;
    };
    return input;
  }
  function render(t) {
    for (const id of checked) if (!threads.some(item => item.source === id)) checked.delete(id);
    mergeButton.disabled = checked.size < 2;
    splitButton.disabled = !t?.group;
    document.getElementById("merge-settings").hidden = !t?.group;
    if (!t?.group) return;
    options(defaults, t, true);
    defaults.onchange = () => { t.group.destination = defaults.value; persist(); };
  }
  timeline.on("layoutChanged", ({threadId}) => {
    const group = prefs.groups.find(g => g.id === threadId);
    if (group) {
      try { localStorage.setItem(layoutKey(threadId), JSON.stringify(timeline.exportLayout(threadId))); }
      catch { setStatus(tr("Could not save the merged layout in this browser.")); }
    }
  });
  return {build, checked, members, writable, title, accepts, destination, options, checkbox, render, remove, merge, layout};
})();
