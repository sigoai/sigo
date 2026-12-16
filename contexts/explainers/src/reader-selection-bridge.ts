export function explainerSelectionBridge(mobile: boolean): string {
  return String.raw`
  const scopeSelector = "p,div,section,article,aside,main,figure,figcaption,blockquote,li,dt,dd,pre,td,th,h1,h2,h3,h4,h5,h6,summary";
  const skipText = "script,style,template,noscript,svg";
  const parts = new Map();
  let priorSelected;
  let ledger;
  const pathOf = (element) => {
    const segments = [];
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      let index = 1;
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.localName === node.localName) index++;
      }
      segments.unshift(node.localName + "[" + index + "]");
      if (segments.length > 48) return null;
    }
    return segments.length ? "/" + segments.join("/") : "";
  };
  const isVisible = (element) =>
${
  mobile
    ? String.raw`    element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ??
    (getComputedStyle(element).visibility === "visible" && element.getClientRects().length > 0);
`
    : String.raw`    element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
`
}  const textScope = (node) => node.parentElement?.closest(scopeSelector) ?? document.body;
  function readDocument() {
    if (ledger) return ledger;
    const scopes = new Map();
    let bytes = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement || node.parentElement.closest(skipText) || !isVisible(node.parentElement)) continue;
      const scope = textScope(node);
      const entry = scopes.get(scope) ?? { text: "", nodes: [] };
      bytes += node.length;
      if (bytes > 512 * 1024 || entry.text.length + node.length > 128 * 1024) return [];
      entry.nodes.push({ node, start: entry.text.length });
      entry.text += node.data;
      scopes.set(scope, entry);
      if (scopes.size > 2500) return [];
    }
    const result = [];
    for (const [element, { text, nodes }] of scopes) {
      const path = pathOf(element);
      if (path === null || path.length > 1024 || !text.trim()) continue;
      const shape = { kind: "text", path, text };
      parts.set(path, { element, nodes, shape });
      result.push(shape);
    }
    for (const element of document.querySelectorAll("svg [id], svg [aria-label], svg [role=img], svg")) {
      if (!isVisible(element) || element.closest("defs,clipPath,mask,pattern,marker")) continue;
      const diagram = element.closest("svg");
      const label = element.getAttribute("aria-label") || element.querySelector(":scope > title")?.textContent;
      const quote = (label || diagram.getAttribute("aria-label") || "").trim();
      const path = pathOf(element);
      if (!quote || quote.length > 2048 || path === null || path.length > 1024) continue;
      const shape = { kind: "svg", path, key: label && element.id.length <= 256 ? element.id || null : null,
        quote, prefix: (diagram.previousElementSibling?.textContent || "").slice(-128),
        suffix: (diagram.nextElementSibling?.textContent || "").slice(0, 128) };
      bytes += shape.quote.length + shape.prefix.length + shape.suffix.length;
      if (bytes > 512 * 1024 || result.length >= 2500) {
        parts.clear();
        return [];
      }
      parts.set(path, { element, shape });
      result.push(shape);
    }
    ledger = result;
    return ledger;
  }
  const shipSelection = (location, bounds) => {
    priorSelected = location;
    parent.postMessage({ kind: "explainer-selection", location,
      rect: { left: bounds.left, top: bounds.top, bottom: bounds.bottom } }, "*");
  };
  function selectedText() {
    const selection = getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
    const range = selection.getRangeAt(0);
    const path = pathOf(textScope(range.startContainer));
    if (path !== pathOf(textScope(range.endContainer))) return;
    const nodes = parts.get(path)?.nodes;
    if (!nodes) return;
    const startNode = nodes.find(({ node }) => node === range.startContainer);
    const endNode = nodes.find(({ node }) => node === range.endContainer);
    if (!startNode || !endNode) return;
    const start = startNode.start + range.startOffset;
    const end = endNode.start + range.endOffset;
    if (end <= start || end - start > 2048) return;
    return { kind: "text", path, start, end };
  }
  function marks(locations) {
${
  mobile
    ? String.raw`    const highlight = typeof Highlight === "function" ? new Highlight() : null;
`
    : String.raw`    const highlight = new Highlight();
`
}    const diagrams = [];
    for (const location of locations) {
      if (!location || typeof location.path !== "string") continue;
      const part = parts.get(location.path);
      if (!part || part.shape.kind !== location.kind) continue;
      if (location.kind === "svg") {
        diagrams.push(part.element);
        continue;
      }
      const start = part.nodes.findLast(({ start }) => start <= location.start);
      const end = part.nodes.findLast(({ start }) => start < location.end);
      if (!start || !end || !Number.isInteger(location.start) || !Number.isInteger(location.end) ||
        location.end > part.shape.text.length || location.start >= location.end) continue;
      const range = new Range();
      range.setStart(start.node, location.start - start.start);
      range.setEnd(end.node, location.end - end.start);
${
  mobile
    ? String.raw`      highlight?.add(range);
`
    : String.raw`      highlight.add(range);
`
}    }
${
  mobile
    ? String.raw`    if (highlight) CSS.highlights.set("sigo-follow-up", highlight);
`
    : String.raw`    CSS.highlights.set("sigo-follow-up", highlight);
`
}    for (const prior of document.querySelectorAll("[data-sigo-follow-up-mark]")) prior.removeAttribute("data-sigo-follow-up-mark");
    for (const element of diagrams) element.setAttribute("data-sigo-follow-up-mark", "");
  }
${
  mobile
    ? String.raw`  if (typeof CSSStyleSheet.prototype.replaceSync === "function" && "adoptedStyleSheets" in document) {
    const selectionStyle = new CSSStyleSheet();
    selectionStyle.replaceSync("::highlight(sigo-follow-up) { background-color: color-mix(in srgb, Highlight 25%, transparent); text-decoration: underline Highlight; } [data-sigo-follow-up-mark] { outline: 2px solid Highlight; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, selectionStyle];
  }
`
    : String.raw`  const selectionStyle = new CSSStyleSheet();
  selectionStyle.replaceSync("::highlight(sigo-follow-up) { background-color: color-mix(in srgb, Highlight 25%, transparent); text-decoration: underline Highlight; } [data-sigo-follow-up-mark] { outline: 2px solid Highlight; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, selectionStyle];
`
}  function refreshModel() {
    ledger = undefined;
    parts.clear();
    parent.postMessage({ kind: "explainer-selection-page", page: readDocument() }, "*");
  }
  addEventListener("load", refreshModel, { once: true });
  document.addEventListener("toggle", refreshModel, true);
  function reportSelection(event) {
    if (!event.isTrusted) return;
    const text = selectedText();
    if (text) {
      shipSelection(text, getSelection().getRangeAt(0).getBoundingClientRect());
      return;
    }
    const target = event.target;
    if (event.type === "pointerup" && target instanceof SVGElement) {
      for (let element = target; element instanceof SVGElement; element = element.parentElement) {
        const part = parts.get(pathOf(element));
        if (part?.shape.kind !== "svg") continue;
        shipSelection({ kind: "svg", path: part.shape.path }, element.getBoundingClientRect());
        return;
      }
    }
    if (priorSelected) {
      priorSelected = undefined;
      parent.postMessage({ kind: "explainer-selection-clear" }, "*");
    }
  }
${
  mobile
    ? String.raw`  if (document.querySelector("meta[name=sigo-text-scale]")) document.addEventListener("selectionchange", () => {
    if (priorSelected?.kind === "svg" && getSelection()?.isCollapsed) return;
    const selection = selectedText();
    if (selection) {
      shipSelection(selection, getSelection().getRangeAt(0).getBoundingClientRect());
    } else if (priorSelected) {
      priorSelected = undefined;
      parent.postMessage({ kind: "explainer-selection-clear" }, "*");
    }
  });
`
    : String.raw``
}  document.addEventListener("pointerup", reportSelection);
  document.addEventListener("keyup", reportSelection);
  addEventListener("scroll", () => {
    if (!priorSelected) return;
    const part = parts.get(priorSelected.path);
    const bounds = priorSelected.kind === "svg" ? part?.element.getBoundingClientRect() :
      getSelection()?.rangeCount ? getSelection().getRangeAt(0).getBoundingClientRect() : undefined;
    if (bounds) parent.postMessage({ kind: "explainer-selection-position",
      rect: { left: bounds.left, top: bounds.top, bottom: bounds.bottom } }, "*");
  }, { passive: true });
  addEventListener("message", (event) => {
    if (event.source !== parent || !event.data || event.data.kind !== "explainer-marks" ||
      !Array.isArray(event.data.locations) || event.data.locations.length > 250) return;
    marks(event.data.locations);
  });
`;
}
