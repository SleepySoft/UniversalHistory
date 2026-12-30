// The API resolves a document from the loaded source. Never infer a path here.

const documentButton = byId("open-document");
let documentRequest = 0;

function updateDocumentButton(source) {
  byId("analyze-document").hidden = !documents.has(source);
  documentButton.hidden = !documents.has(source);
  documentButton.textContent = tr("Source document · {name}", {name:documents.get(source) || ""});
  const label = document.querySelector('label[for="ed-event"]');
  label.textContent = documents.has(source) ? tr("Event note (separate from document)") : tr("Markdown");
}
function documentUrl(source, id) {
  const query = new URLSearchParams({source});
  if (id) query.set("event_id", id);
  return "/api/document?" + query;
}
let evidenceRevision = null;
function captureEvidence(quote, revision) {
  if (evidenceRevision && evidenceRevision !== revision) {
    byId("editor-error").textContent = tr("Document changed. Your draft is preserved.");
    return;
  }
  const labels = labelTableLabels();
  labels.evidence = [...new Set([...(labels.evidence || []), quote])];
  syncTable(labels);
  evidenceRevision = revision;
  markDirty();
  byId("editor-error").textContent = tr("Quote added to draft");
}
async function showDocumentContent(event) {
  if (!documents.size) return;
  const target = byId("page-content");
  const block = document.createElement("section");
  block.className = "detail-value";
  target.prepend(block);
  try {
    const sources = await api("/api/events/" + encodeURIComponent(event.uuid) + "/documents");
    if (!block.isConnected) return;
    if (sources.length && block.nextSibling?.nodeType === Node.TEXT_NODE) block.nextSibling.remove();
    for (const other of sources) {
      if (other.source === event.source) continue;
      const link = document.createElement("button");
      link.className = "btn evidence-link";
      link.textContent = tr("Source document · {name}", {name:other.name});
      link.onclick = () => openDocument(null, other.source);
      block.append(link);
    }
    if (!documents.has(event.source)) return;
    const doc = await api(documentUrl(event.source, event.uuid));
    if (!block.isConnected) return;
    const heading = document.createElement("strong");
    heading.textContent = doc.name;
    block.append(heading);
    for (const anchor of doc.anchors) {
      const link = document.createElement("button");
      link.className = "btn evidence-link";
      link.textContent = (anchor.start == null ? tr("Review quote") : tr("Locate quote")) + " · " + anchor.quote;
      link.onclick = () => openDocument(anchor.quote);
      block.append(link);
    }
    const body = document.createElement("div");
    block.append(body);
    if (/\.md$/i.test(doc.name)) renderMarkdown(body, doc.text);
    else body.textContent = doc.text;
  } catch (error) { block.textContent = localError(error); }
}
async function openDocument(quote, source = activeEditorSource()) {
  const owner = activeEditorSource();
  const id = selected?.uuid;
  const version = ++documentRequest;
  const field = byId("document-body"), save = byId("document-save");
  const status = byId("document-status");
  try {
    const doc = await api(documentUrl(source, id));
    if (version !== documentRequest || owner !== activeEditorSource() || id !== selected?.uuid) return;
    byId("document-title").textContent = doc.name;
    field.value = doc.text;
    field.defaultValue = field.value;
    const cite = byId("document-cite");
    cite.hidden = owner !== source || !["form", "labels"].includes(editorTab);
    cite.onclick = () => {
      const quote = field.value.slice(field.selectionStart, field.selectionEnd);
      if (!quote.trim() || field.value !== field.defaultValue) {
        status.textContent = tr("Select a passage in the saved document.");
        return;
      }
      captureEvidence(quote, doc.revision);
      dismissDocument();
    };
    status.textContent = "";
    save.disabled = false;
    openDialog("document-dialog");
    field.focus();
    const anchor = quote ? doc.anchors.find(a => a.quote === quote) : (source !== owner ? doc.anchors[0] : null);
    if (anchor && anchor.start != null) {
      const prefix = Array.from(doc.text).slice(0, anchor.start).join("").replace(/\r\n?/g, "\n");
      const end = prefix.length + anchor.quote.replace(/\r\n?/g, "\n").length;
      field.setSelectionRange(prefix.length, end);
      field.blur(); field.focus();
    } else if (quote || anchor) status.textContent = tr("Review quote");
    save.onclick = async () => {
      save.disabled = true;
      field.readOnly = true;
      try {
        const data = {revision:doc.revision, text:field.value};
        await api(documentUrl(source), {method:"PUT", headers:{"Content-Type":"application/json"},
          body:JSON.stringify(data)});
        byId("document-dialog").classList.remove("open");
        if (selected?.uuid === id && editorTab === "content" && selected) {
          renderDetails(selected);
          showDocumentContent(selected);
        }
      } catch (error) { status.textContent = localError(error); }
      finally { save.disabled = false; field.readOnly = false; }
    };
  } catch (error) { byId("editor-error").textContent = localError(error); }
}
documentButton.onclick = () => openDocument();

function dismissDocument() {
  const field = byId("document-body");
  if (!field.readOnly && (field.value === field.defaultValue || confirm(tr("Discard unsaved changes?"))))
    byId("document-dialog").classList.remove("open");
}
byId("document-close").onclick = dismissDocument;
byId("document-dialog").onclick = e => { if (e.target === e.currentTarget) dismissDocument(); };
byId("analyze-document").onclick = async () => {
  const source = activeEditorSource(), version = selectionVersion;
  try {
    const doc = await api(documentUrl(source));
    if (source === activeEditorSource() && version === selectionVersion) analyzeText(doc.text, doc.revision);
  } catch (error) { analysisMessage(localError(error)); }
};
