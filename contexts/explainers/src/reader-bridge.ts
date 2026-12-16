import { EXPLAINER_SELECTION_BRIDGE } from "./reader-selection-bridge.ts";

// This program is the only script admitted by the static reader's CSP. Keep the byte-for-byte
// hash in the Workbench response policies in sync with the source.
export const EXPLAINER_READER_BRIDGE: string = `(() => {
  if (self === parent || self.origin !== "null") return;
  for (const target of document.querySelectorAll("[data-sigo-style]")) {
    target.style.cssText = target.getAttribute("data-sigo-style");
  }
  for (const source of document.querySelectorAll("template[data-sigo-sheet]")) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(source.content.textContent);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } catch {
      // An unsupported stylesheet does not affect the static document.
    }
  }
  const reportPosition = () => parent.postMessage({ kind: "explainer-position", y: scrollY }, "*");
  addEventListener("load", () => {
    document.fonts.ready.then(() => {
      scrollTo(0, Number(document.querySelector("meta[name=sigo-position]").content));
      reportPosition();
      addEventListener("scroll", reportPosition, { passive: true });
    });
  }, { once: true });
  document.addEventListener("click", (event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const target = event.target.closest("[data-sigo-link]");
    if (!target) return;
    event.preventDefault();
    parent.postMessage({ kind: "explainer-link", url: target.getAttribute("data-sigo-link") }, "*");
  });
${EXPLAINER_SELECTION_BRIDGE}
})();`;

export const EXPLAINER_READER_HASH = "sha256-YK7AKqwXmUi/EdUaUiAAG14o92bUAikBh1wequ6n7jY=";
