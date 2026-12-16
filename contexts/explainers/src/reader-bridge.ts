import { EXPLAINER_SEARCH_BRIDGE } from "./reader-search-bridge.ts";
import { EXPLAINER_SELECTION_BRIDGE } from "./reader-selection-bridge.ts";

// This program is the only script admitted by the static reader's CSP. Keep the byte-for-byte
// hash in the Workbench response policies in sync with the source.
export const EXPLAINER_READER_BRIDGE: string = `(() => {
  if (self === parent || self.origin !== "null") return;
  for (const target of document.querySelectorAll("[data-sigo-style]")) {
    target.style.cssText = target.getAttribute("data-sigo-style");
  }
  const scale = Number(document.querySelector("meta[name=sigo-text-scale]")?.content);
  if (Number.isFinite(scale) && scale >= 100 && scale <= 300) {
    document.documentElement.style.setProperty("-webkit-text-size-adjust", scale + "%");
    document.documentElement.style.setProperty("text-size-adjust", scale + "%");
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
  const changes = document.querySelectorAll("[data-sigo-change]");
  if (changes.length) {
    for (const mark of changes) {
      const kind = mark.getAttribute("data-sigo-change-kind");
      const color = document.querySelector(kind === "added" ? 'meta[name=sigo-diff-added]' : 'meta[name=sigo-diff-removed]')?.content;
      mark.style.setProperty("background-color", color, "important");
      mark.style.setProperty("color", "inherit", "important");
      mark.style.setProperty("display", "block", "important");
      mark.style.setProperty("text-decoration", kind === "added" ? "none" : "line-through", "important");
    }
    addEventListener("message", (event) => {
      if (event.source !== parent || event.data?.kind !== "explainer-change" ||
        !Number.isSafeInteger(event.data.order) || event.data.order < 1 || event.data.order > changes.length) return;
      for (const mark of changes) {
        if (Number(mark.getAttribute("data-sigo-change")) !== event.data.order) continue;
        mark.scrollIntoView({ block: "center" });
        break;
      }
    });
  }
  const reportPosition = () => parent.postMessage({ kind: "explainer-position", y: scrollY }, "*");
  addEventListener("load", () => {
    document.fonts.ready.then(() => {
      scrollTo(0, Number(document.querySelector("meta[name=sigo-position]").content));
${EXPLAINER_SEARCH_BRIDGE}
      reportPosition();
      addEventListener("scroll", reportPosition, { passive: true });
    });
  }, { once: true });
  document.addEventListener("click", (event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const link = event.target.closest("a");
    if (!link) return;
    const external = link.getAttribute("data-sigo-link");
    if (external) {
      event.preventDefault();
      parent.postMessage({ kind: "explainer-link", url: external }, "*");
      return;
    }
    const fragment = link.getAttribute("href");
    if (!fragment?.startsWith("#")) return;
    event.preventDefault();
    if (fragment === "#") {
      scrollTo(0, 0);
      return;
    }
    const name = fragment.slice(1);
    let decoded;
    try { decoded = decodeURIComponent(name); } catch { decoded = name; }
    document.getElementById(decoded)?.scrollIntoView();
  });
${EXPLAINER_SELECTION_BRIDGE}
})();`;

export const EXPLAINER_READER_HASH = "sha256-KbX2OMSrYKP5jzyxW2HA5JHZM6CW6jKrDeOEwqevxOA=";
