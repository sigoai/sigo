import { EXPLAINER_SEARCH_BRIDGE } from "./reader-search-bridge.ts";
import { explainerSelectionBridge } from "./reader-selection-bridge.ts";

// This program is the only script admitted by the static reader's CSP. Keep the byte-for-byte
// hash in the Workbench response policies in sync with the source.
function readerBridge(mobile: boolean): string {
  return `(() => {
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
      changes[event.data.order - 1]?.scrollIntoView({ block: "center" });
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
${explainerSelectionBridge(mobile)}
})();`;
}

export const EXPLAINER_READER_BRIDGE: string = readerBridge(false);
export const MOBILE_EXPLAINER_READER_BRIDGE: string = readerBridge(true);
export const MOBILE_EXPLAINER_READER_HASH = "sha256-bL1jxgybr1GxczsnpRssCv/rXtr8KUeUIJ3iRFRpiXY=";

export const EXPLAINER_READER_HASH = "sha256-/Q9kq/ZjEkRGqo/eFts/+G0Cjcj0U4DYOAngV7hIqaE=";

export const EXPLAINER_OVERLAY_BRIDGE: string =
  EXPLAINER_READER_BRIDGE +
  `
(() => {
  if (self === parent || self.origin !== "null") return;
  // Keep the entire press in the frame, including key repeats and release.
  let ownsEscape = false;
  addEventListener("keydown", (event) => {
    if (!event.isTrusted || event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    if (!event.repeat) ownsEscape = true;
    if (ownsEscape) event.preventDefault();
  });
  addEventListener("keyup", (event) => {
    if (!event.isTrusted || event.key !== "Escape" || !ownsEscape) return;
    ownsEscape = false;
    event.preventDefault();
    parent.postMessage({ kind: "explainer-escape" }, "*");
  });
})();`;

export const EXPLAINER_OVERLAY_HASH = "sha256-GZaDvQqe7HN8xDq72RijckVKlF3u0b+7aKQO+6k/F6w=";
