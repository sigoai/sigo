import { z } from "zod";

// Current page origin and full-page navigations that leave the SPA. In-app navigation always goes through the router;
// this module only handles what the router cannot: reading this site's origin (for account callbacks and same-origin relay checks),
// navigating to third-party sign-in or reloading into another service's home page, and consuming one-time query params before
// the router starts (local workbench token). Components never touch `window.location` directly; they go through these helpers.

/** Origin of this site (Web or desktop protocol); browser-only. */
export function pageOrigin(): string {
  return window.location.origin;
}

/** Origin of this site when running in a browser, or `fallback` in non-browser environments. */
export function pageOriginOr(fallback: string): string {
  return typeof window !== "undefined" ? window.location.origin : fallback;
}

/** Full current URL when running in a browser, or `fallback` in non-browser environments. */
export function pageHrefOr(fallback: string): string {
  return typeof window !== "undefined" ? window.location.href : fallback;
}

/** Current pathname + search route when running in a browser, or `fallback` in non-browser environments. */
export function pageRouteOr(fallback = "/"): string {
  return typeof window !== "undefined"
    ? `${window.location.pathname}${window.location.search}`
    : fallback;
}

/** Leave the SPA via full-page navigation (third-party sign-in, reload after switching service); use router for in-app navigation. */
export function leaveApp(href: string): void {
  window.location.assign(href);
}

/** Trigger the Desktop custom-scheme callback deep link (`sh.sigo.desktop:/...`) without leaving the confirmation page. */
export function openDesktopDeepLink(href: string): void {
  // Test builds (`pnpm build:test`) allow Playwright specs to capture outgoing custom-scheme links without launching the host Desktop app.
  if (import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") {
    const sink: unknown = Reflect.get(window, "__sigoDesktopDeepLinks");
    if (Array.isArray(sink)) {
      sink.push(href);
      return;
    }
  }
  window.location.assign(href);
}

/** Full page reload (after switching local core: all terminal streams, layouts, and directories start fresh for the new core). */
export function reloadPage(): void {
  window.location.reload();
}

const historyStateSchema = z.record(z.string(), z.unknown());

/**
 * Remove a single key from `window.history.state` via `history.replaceState` while preserving TanStack Router's internal keys,
 * so one-time credentials passed via in-app navigation state never persist in browser session history.
 */
export function clearHistoryStateKey(key: string): void {
  const parsed = historyStateSchema.safeParse(window.history.state);
  if (!parsed.success || !(key in parsed.data)) return;
  const next = { ...parsed.data };
  delete next[key];
  window.history.replaceState(
    next,
    "",
    `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );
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

/** Consume a single fragment parameter and preserve the rest of the URL. */
export function takeHashParam(name: string): string | null {
  const url = new URL(window.location.href);
  const params = new URLSearchParams(url.hash.slice(1));
  const value = params.get(name);
  if (value === null) return null;
  params.delete(name);
  url.hash = params.toString();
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
