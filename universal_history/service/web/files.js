"use strict";

// Device and remote files enter the same library as editable copies.
// Only the browser contacts third-party hosts. Never forward credentials.
const byId = id => document.getElementById(id);
const maxBytes = 16 * 1024 * 1024;
function remoteUrl(value, base) {
  const url = new URL(value, base);
  if (url.username || url.password || !(url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error(tr("Use HTTPS or a local development URL."));
  }
  if (url.hostname === "github.com" && /^\/[^/]+\/[^/]+\/blob\//.test(url.pathname)) {
    url.hostname = "raw.githubusercontent.com";
    url.pathname = url.pathname.replace("/blob/", "/");
  }
  return url;
}
async function fetchRemote(url) {
  const response = await fetch(url, {credentials:"omit", referrerPolicy:"no-referrer",
    signal:AbortSignal.timeout(30000)});
  if (!response.ok) throw new Error(tr("Remote server returned {status}", {status:response.status}));
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(tr("File exceeds 16 MiB."));
    }
    chunks.push(value);
  }
  return {blob:new Blob(chunks), url:response.url};
}
function loadLibraryFile(id) {
  return api("/api/files/load", {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({file_id:id})
  });
}
function updateFileSelection() {
  const selected = fileList.querySelectorAll("input:checked");
  byId("file-batch").hidden = !selected.length;
  byId("file-count").textContent = tr("{count} files selected", {count:selected.length});
  byId("file-count").title = [...selected].map(check => check.getAttribute("aria-label")).join("\n");
  byId("load-merged").disabled = selected.length < 2;
}
async function openSelected(merge) {
  const target = fileTarget;
  const checks = [...fileList.querySelectorAll("input:checked")];
  const sources = new Set();
  let count = 0;
  const controls = byId("file-dialog").querySelector(".dialog");
  controls.inert = true;
  try {
    for (const check of checks) {
      const result = await loadLibraryFile(check.value);
      for (const source of result.sources) sources.add(source);
      count += result.event_count;
      check.checked = false;
    }
    await openLoadedFile({sources:[...sources], event_count:count}, target, merge);
  } catch (error) {
    // The backend commits each successful load independently.
    if (sources.size) await reload();
    throw error;
  } finally {
    controls.inert = false;
    updateFileSelection();
  }
}
runFileAction(byId("load-checked"), () => openSelected(false));
runFileAction(byId("load-merged"), () => openSelected(true));
async function openLoadedFile(result, target, merge = false) {
  for (const source of result.sources) {
    const meta = threadMeta(source);
    meta.visible = true;
    if (target) meta.side = target.side;
  }
  // Same-side bands run from the axis outwards. Keep existing neighbours in order.
  if (target?.after && !result.sources.includes(target.after)) {
    const incoming = result.sources.map(threadMeta);
    const ordered = Object.values(prefs.threadMeta).filter(meta => !incoming.includes(meta))
      .sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
    const index = ordered.indexOf(prefs.threadMeta[sourceKey(target.after)]);
    if (index >= 0) {
      ordered.splice(index + 1, 0, ...incoming);
      ordered.forEach((meta, order) => { meta.order = order; });
    }
  }
  persist();
  await reload();
  closeDialog("file-dialog");
  if (result.sources.length && result.sources.every(source => entitySources.has(source))) {
    openBrowse("", "", result.sources[0]);
    return;
  }
  if (merge) {
    const selected = threads.filter(t => !t.custom && threadGroups.members(t).some(id => result.sources.includes(id)));
    if (selected.some(t => threadGroups.members(t).some(id => !result.sources.includes(id)))) {
      openThreadManager();
      byId("thread-error").textContent = tr("Split the existing group first or select all its files.");
      return;
    }
    threadGroups.merge(selected);
  }
  fitToView("main");
  if (!result.event_count) openEditorForNew(result.sources[0]);
  else if (selected && result.sources.includes(selected.source) && !editorDirty) {
    if (allEvents.some(item => item.uuid === selected.uuid)) await showEvent(selected.uuid);
    else { selected = null; editor.classList.remove("open"); resize(); }
  }
}
async function importCopy(name, data, target = fileTarget) {
  if (!name || !/\.(his|json|ya?ml|md|txt)$/i.test(name)) throw new Error(tr("Choose a YAML, Markdown, text, HIS or JSON file."));
  if (data.size > maxBytes) throw new Error(tr("File exceeds 16 MiB."));
  let result;
  try {
    result = await api("/api/files/import?" + new URLSearchParams({name}), {
      method:"POST", body:data, headers:{"Content-Type":"application/octet-stream"}
    });
  } catch (error) {
    if (error.status !== 409 || !error.message.startsWith("File already exists")) throw error;
    const nextName = prompt(tr("A file with this name already exists. Name the new copy:"), name);
    if (!nextName || nextName === name) return;
    return importCopy(nextName, data, target);
  }
  await openLoadedFile(result, target);
  setStatus(tr("Opened {file}", {file:sourceDisplay(result.sources[0])}));
}
function runFileAction(button, task) {
  button.onclick = async () => {
    button.disabled = true;
    fileError.textContent = "";
    try { await task(); }
    catch (error) {
      fileError.textContent = error.message === "Failed to fetch"
        ? tr("Cannot fetch this URL. Check network and CORS, or import a downloaded copy.") : localError(error);
    } finally { button.disabled = false; }
  };
}
async function importRemote(url, name, target = fileTarget) {
  const {blob} = await fetchRemote(url);
  if (!blob.size) throw new Error(tr("Remote file is empty."));
  await importCopy(name, blob, target);
}
const remoteInput = byId("remote-url");
runFileAction(byId("fetch-file"), () => {
  const url = remoteUrl(remoteInput.value.trim());
  return importRemote(url, decodeURIComponent(url.pathname.split("/").pop()));
});
runFileAction(byId("fetch-list"), async () => {
  const {blob, url} = await fetchRemote(remoteUrl(remoteInput.value.trim()));
  const catalog = JSON.parse(await blob.text());
  const files = Array.isArray(catalog) ? catalog : catalog?.files;
  if (!Array.isArray(files)) throw new Error(tr("Expected a files array."));
  const rows = [];
  for (const file of files) {
    const link = file?.download_url || file?.url;
    if (!link || !/\.(his|json|ya?ml|md|txt)$/i.test(file.name)) continue;
    const target = remoteUrl(link, url);
    const relative = (typeof file.path === "string" ? file.path : file.name).replaceAll("\\", "/");
    const name = file.name.split(/[\\/]/).pop();
    const row = document.createElement("div");
    row.className = "file-item";
    const info = document.createElement("div");
    info.className = "file-details";
    const title = document.createElement("strong"), path = document.createElement("div");
    title.textContent = name;
    path.className = "file-path";
    path.textContent = target.origin + target.pathname;
    info.append(title, path);
    const action = document.createElement("button");
    action.className = "btn";
    action.textContent = tr("Import copy");
    runFileAction(action, () => importRemote(target, name));
    row.append(info, action);
    rows.push({path:relative, row});
  }
  byId("file-query").value = "";
  showFileTree(rows);
  if (!rows.length) fileList.textContent = tr("No supported files in this catalog.");
});
runFileAction(byId("create-file"), () => importCopy(byId("new-name").value.trim(), new Blob()));
byId("browse-local").onclick = () => byId("local-file").click();
byId("local-file").onchange = async event => {
  const target = fileTarget;
  const files = [...event.target.files];
  event.target.value = "";
  if (!files.length) return;
  try {
    if (files.length === 1) return await importCopy(files[0].name, files[0], target);
    const body = files.find(f => /\.(md|txt)$/i.test(f.name));
    const side = files.find(f => f.name.replace(/\.ya?ml$/i, "") === body?.name && f !== body);
    if (files.length !== 2 || !body || !side)
      throw new Error(tr("Select one file or a document and its matching YAML."));
    if (body.size + side.size > maxBytes) throw new Error(tr("File exceeds 16 MiB."));
    const decode = async file => new TextDecoder("utf-8", {fatal:true}).decode(await file.arrayBuffer());
    const data = {text:await decode(body), yaml:await decode(side)};
    const result = await api("/api/files/import-pair?" + new URLSearchParams({name:body.name}), {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)
    });
    await openLoadedFile(result, target);
  } catch (error) { fileError.textContent = localError(error); }
};
byId("local-list").onclick = refreshFiles;

// Keep local folder choices while the dialog is closed. Search only changes the view.
const localFolders = new Map();
let rememberFolders = () => {};
function showFileTree(entries) {
  rememberFolders();
  const query = byId("file-query");
  fileList.replaceChildren();
  updateFileSelection();
  const root = {children:new Map(), files:[]};
  const folders = [];
  for (const entry of entries) {
    const parts = entry.path.split("/").filter(Boolean);
    parts.pop();
    if (entry.root) parts.unshift(entry.root);
    let parent = root;
    for (const name of parts) {
      if (!parent.children.has(name)) parent.children.set(name, {children:new Map(), files:[]});
      parent = parent.children.get(name);
    }
    entry.search = [entry.root, entry.path, entry.row.textContent].join(" ").toLowerCase();
    parent.files.push(entry);
  }
  const state = entries[0]?.root ? localFolders : new Map();
  function render(node, container, prefix) {
    for (const [name, child] of [...node.children].sort(([a],[b]) => a.localeCompare(b, undefined, {numeric:true}))) {
      const folder = document.createElement("details");
      const isRoot = state === localFolders && !prefix;
      folder.className = isRoot ? "file-folder file-root" : "file-folder";
      const key = prefix ? prefix + "/" + name : name;
      const summary = document.createElement("summary");
      const count = document.createElement("small");
      summary.append(name, count);
      const body = document.createElement("div");
      folder.append(summary, body);
      container.append(folder);
      child.view = {folder, count, key, isRoot};
      folders.push(child.view);
      render(child, body, key);
    }
    for (const file of node.files) container.append(file.row);
  }
  render(root, fileList, "");
  function filter(node, text) {
    let total = 0;
    for (const file of node.files) {
      const match = file.search.includes(text);
      file.row.style.display = match ? "" : "none";
      if (match) total++;
    }
    for (const child of node.children.values()) {
      const matches = filter(child, text);
      const {folder, count, key, isRoot} = child.view;
      count.textContent = matches;
      folder.hidden = !matches;
      folder.open = text ? !!matches : (state.get(key) ?? isRoot);
      total += matches;
    }
    return total;
  }
  const empty = document.createElement("div");
  empty.className = "dialog-empty";
  empty.textContent = tr("No matching files");
  if (entries.length) fileList.append(empty);
  let searching = false;
  rememberFolders = () => {
    if (!searching) for (const {key, folder} of folders) state.set(key, folder.open);
  };
  query.oninput = () => {
    const text = query.value.trim().toLowerCase();
    if (text) rememberFolders();
    searching = !!text;
    empty.hidden = !!filter(root, text);
    fileList.scrollTop = 0;
  };
  query.oninput();
  for (const [id, open] of [["file-expand", true], ["file-collapse", false]]) {
    const button = byId(id);
    button.hidden = !folders.length;
    button.onclick = () => {
      for (const {folder} of folders) if (!folder.hidden) folder.open = open;
    };
  }
}
