"use strict";

// Only file-backed threads participate. A named layout is an explicit working
// copy. Never redirect its changes into the automatically saved default.
const layoutFiles = (() => {
  const states = new Map();
  const url = (source, name = "") => "/api/layout?" + new URLSearchParams({source, name});
  const select = document.getElementById("layout-choice");
  const info = document.getElementById("layout-info");
  const load = document.getElementById("layout-load");
  const save = document.getElementById("layout-save");
  const copy = document.getElementById("layout-copy");
  const controls = document.getElementById("layout-files");

  select.onchange = () => {
    const s = states.get(managerSelection);
    save.disabled = !s?.name || s.busy || !s.dirty || !!s.error || select.value !== s.name;
    copy.disabled = !s || s.busy || select.value !== s.name;
  };

  function render() {
    const s = states.get(managerSelection);
    controls.hidden = !s;
    if (!s) return;
    select.replaceChildren(new Option(tr("Default layout"), ""));
    for (const name of s.names) select.add(new Option(name, name));
    select.value = s.name;
    save.disabled = !s.name || s.busy || !s.dirty || !!s.error;
    copy.disabled = load.disabled = s.busy;
    info.textContent = s.error || (s.busy ? tr("Saving…") : s.name
      ? tr("Manual save") + (s.dirty ? " *" : "") : tr("Auto-save"));
    if (s.file) info.textContent += " · " + s.file;
  }

  function report(s, error) {
    s.error = localError(error);
    setStatus(s.error);
  }

  async function flush(s) {
    if (s.busy || s.error || !s.dirty) return;
    s.busy = true;
    render();
    try {
      do {
        const tracks = s.tracks;
        const result = await api(url(s.source, s.name) + "&revision=" + s.revision, {
          method:"PUT", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({version:1, tracks})
        });
        s.revision = result.revision;
        s.file = result.file;
        s.dirty = tracks !== s.tracks;
      } while (!s.name && s.dirty);
    } catch (error) { report(s, error); }
    finally { s.busy = false; render(); }
  }

  timeline.on("layoutChanged", ({threadId}) => {
    const s = states.get(threadId);
    if (!s) return;
    s.layout = timeline.exportLayout(threadId);
    s.tracks = s.layout.tracks;
    s.dirty = true;
    if (!s.name) flush(s);
    render();
  });

  function install(source, data) {
    const tracks = data.layout?.tracks || [];
    // On the first conversion only, preserve pre-file manual track preferences.
    if (!data.layout && !data.name && !data.error) {
      const pins = threadMeta(source).pins || {};
      for (const [id, pin] of Object.entries(pins)) {
        if (!Number.isInteger(pin.track) || pin.track < 0 || pin.track > 10000) continue;
        while (tracks.length <= pin.track) tracks.push({name:"", events:[]});
        tracks[pin.track].events.push({id, part:0, manual:true});
      }
    }
    states.set(source, {...data,source,tracks,busy:false,dirty:false});
  }

  async function fetchMissing(sources) {
    return Promise.all(sources.filter(item => item.path && !states.has(item.source)).map(async item => {
      try { return [item.source, await api(url(item.source))]; }
      catch (error) { return [item.source, {name:"", names:[], error:localError(error)}]; }
    }));
  }

  function attach(results) {
    for (const [source, data] of results) {
      if (states.has(source)) continue;
      install(source, data);
      if (data.error) setStatus(data.error);
    }
  }

  load.onclick = async () => {
    const s = states.get(managerSelection), name = select.value;
    if (!s || s.busy || (s.dirty && !confirm(tr("Discard unsaved layout changes?")))) return;
    try {
      const data = await api(url(s.source, name));
      if (name && !data.layout) throw new Error(tr("Layout not found"));
      if (states.get(s.source) !== s || s.busy) return;
      install(s.source, data);
      timeline.importLayout(s.source,data.layout,{repairDefault:!name && !!data.layout});
      render();
    } catch (error) { alert(localError(error)); }
  };
  save.onclick = () => {
    const s = states.get(managerSelection);
    if (s?.name && select.value === s.name) flush(s);
  };
  copy.onclick = async () => {
    const s = states.get(managerSelection);
    const name = prompt(tr("Name for the new layout"))?.trim();
    if (!s || !name || s.busy || select.value !== s.name) return;
    if (s.names.includes(name)) return alert(tr("Layout name already exists"));
    const next = {...s, name, revision:"", error:"", dirty:true, names:[...s.names,name]};
    s.busy = true;
    render();
    await flush(next);
    s.busy = false;
    if (next.error) alert(next.error);
    else {
      states.set(s.source, next);
      if (controls.closest(".open")) setStatus(tr("Manual save") + " · " + next.file);
    }
    render();
  };
  window.addEventListener("beforeunload", event => {
    if ([...states.values()].some(s => s.busy || (s.name && s.dirty))) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  return {get:source => states.get(source), render, fetchMissing, attach};
})();
