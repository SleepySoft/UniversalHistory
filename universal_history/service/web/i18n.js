// English source strings are the fallback. Register each locale before init().
const i18n = (() => {
  const locales = new Map();
  const storageKey = "universal-history.locale";
  const bindings = [];
  let current;
  function register(code, name, messages = {}) {
    locales.set(code, {name, messages});
  }
  register("en", "English");

  function translate(key, values = {}) {
    const messages = locales.get(current).messages;
    const text = Object.hasOwn(messages, key) ? messages[key] : key;
    return text.replace(/\{(\w+)\}/g, (token, name) =>
      Object.hasOwn(values, name) ? String(values[name]) : token);
  }

  function preferred() {
    let saved;
    try { saved = localStorage.getItem(storageKey); } catch {}
    if (locales.has(saved)) return saved;
    for (const lang of navigator.languages || [navigator.language]) {
      if (locales.has(lang)) return lang;
      const base = lang.split("-")[0];
      for (const code of locales.keys()) if (code.split("-")[0] === base) return code;
    }
    return "en";
  }

  function apply(code) {
    current = code;
    document.documentElement.lang = code;
    for (const update of bindings) update();
  }

  function init() {
    // Capture only the initial UI. Never walk user records, Markdown or generated options.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const original = node.data, key = original.trim();
      if (!key || node.parentElement.closest("script,style,kbd,datalist,#status,#editor-title,#live-toggle")) continue;
      bindings.push(() => { node.data = original.replace(key, () => translate(key)); });
    }
    for (const attr of ["title", "aria-label", "placeholder"]) {
      for (const el of document.querySelectorAll("[" + attr + "]")) {
        const key = el.getAttribute(attr);
        bindings.push(() => el.setAttribute(attr, translate(key)));
      }
    }
    const select = document.getElementById("language");
    for (const [code, pack] of locales) select.add(new Option(pack.name, code));
    select.value = preferred();
    apply(select.value);
    select.onchange = () => {
      apply(select.value);
      try { localStorage.setItem(storageKey, current); } catch {}
      document.dispatchEvent(new Event("languagechange"));
    };
  }
  return {register, init, translate};
})();
const tr = i18n.translate;

// Keep the original error for conflict handling and API clients.
function localError(error) {
  const message = String(error.message);
  for (const prefix of ["File changed on disk since it was loaded: ", "Invalid file: "]) {
    if (message.startsWith(prefix)) {
      return tr(prefix + "{reason}", {reason: message.slice(prefix.length)});
    }
  }
  return tr(message);
}
