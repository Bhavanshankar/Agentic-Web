// Tiny, safe DOM helpers. Model and network text is ALWAYS inserted as text
// nodes (never innerHTML), so agent output cannot inject markup or script.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Inline **bold** only; everything else stays literal text. */
function inline(text) {
  const frag = document.createDocumentFragment();
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g);
  for (const p of parts) {
    if (/^\*\*[^*]+\*\*$/.test(p)) frag.append(h("strong", {}, p.slice(2, -2)));
    else if (p) frag.append(document.createTextNode(p));
  }
  return frag;
}

/** Minimal, safe rendering of model text: paragraphs, bullet and numbered lists, bold. */
export function renderRichText(text) {
  const root = h("div", { class: "oaw-rich" });
  let list = null;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      if (!list) {
        list = h(/^\s*\d/.test(line) ? "ol" : "ul");
        root.append(list);
      }
      list.append(h("li", {}, inline(bullet[1])));
      continue;
    }
    list = null;
    if (line.trim()) root.append(h("p", {}, inline(line.replace(/^#+\s*/, ""))));
  }
  return root;
}

export const money = (n) => `$${Number(n ?? 0).toFixed(2)}`;
