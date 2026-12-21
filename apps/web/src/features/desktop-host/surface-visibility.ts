/** Custom event dispatched by the native desktop bridge when the Web surface shows or hides. */
export const DESKTOP_SURFACE_VISIBILITY_EVENT = "sigo-surface-visibility";

/**
 * Reports whether the native `sigo.webview` surface is currently presented.
 *
 * Mirrors `document.visibilityState` for ordinary browsers and adds the native desktop surface
 * flag set by `window.__sigoSetSurfaceVisible(false)` while the WKWebView stays mounted hidden
 * (ADR-0093 Web surfaces, SIGO-1150).
 */
export function isDesktopSurfaceVisible(): boolean {
  if (document.visibilityState === "hidden") return false;
  return document.documentElement.dataset.sigoSurfaceVisible !== "false";
}
