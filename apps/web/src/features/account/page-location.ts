// Current page origin and full-page navigations that leave the SPA. In-app navigation always goes through the router;
// this module only handles what the router cannot: reading this site's origin (for account callbacks and same-origin relay checks),
// navigating to third-party sign-in or reloading into another service's home page, and consuming one-time query params before
// the router starts (local workbench token). Components never touch `window.location` directly; they go through these helpers.

/** Origin of the current Web page or Desktop workbench. Available in the browser process. */
export function pageOrigin(): string {
  return window.location.origin;
}

/** Leave the SPA via full-page navigation (third-party sign-in, reload after switching service); use router for in-app navigation. */
export function leaveApp(href: string): void {
  window.location.assign(href);
}

/** Full page reload (after switching local core: all terminal streams, layouts, and directories start fresh for the new core). */
export function reloadPage(): void {
  window.location.reload();
}

/**
 * Consume a query param from the current URL: return its value and remove it from the address bar with `history.replaceState`
 * (so it stays out of history and screenshots). Only called at startup before the router initializes; returns null without modifying the URL if absent.
 */
export function takeSearchParam(name: string): string | null {
  const url = new URL(window.location.href);
  const value = url.searchParams.get(name);
  if (value === null) return null;
  url.searchParams.delete(name);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  return value;
}

/**
 * Consume the URL hash fragment (`#...`) and strip it immediately via `history.replaceState`
 * so short-lived OAuth codes never remain in browser history or screenshots.
 */
export function takeHashFragment(): string {
  const rawHash = window.location.hash;
  if (rawHash) {
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
  }
  return rawHash;
}
