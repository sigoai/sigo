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

/** A tab whose page is not known yet. */
export interface OpenedTab {
  readonly go: (href: string) => void;
  readonly close: () => void;
}

/**
 * Opens a tab while a press is handled, the only time a browser allows it. Undefined where the
 * browser refuses.
 */
export function openTab(title: string): OpenedTab | undefined {
  const tab = window.open("", "_blank");
  if (!tab) return undefined;
  // The page of another site must not reach this one.
  tab.opener = null;
  tab.document.title = title;
  return { go: (href) => tab.location.replace(href), close: () => tab.close() };
}

/** Opens a page of another site beside this one. */
export function openBeside(href: string): void {
  window.open(href, "_blank", "noopener,noreferrer");
}

/** Closes this tab if a page opened it; does nothing in any other. */
export function closeOwnTab(): void {
  window.close();
}

/** Full page reload (after switching local core: all terminal streams, layouts, and directories start fresh for the new core). */
export function reloadPage(): void {
  window.location.reload();
}

const historyStateSchema = z.record(z.string(), z.unknown());

/** Names the entry of the browser history that is open, so that Back leads to the same name again. */
export function pageEntryKey(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const state = historyStateSchema.safeParse(window.history.state);
  const key = state.success ? state.data.__TSR_key : undefined;
  return typeof key === "string" ? key : undefined;
}

/** Discard credentials from earlier Desktop handoffs before creating browser history for the router. */
export function clearRetiredDesktopHandoff(): void {
  if (!/^\/desktop\/connected\/?$/.test(window.location.pathname)) return;
  const state = historyStateSchema.safeParse(window.history.state);
  if (!window.location.hash && !(state.success && "desktopConnected" in state.data)) return;
  const next = state.success ? state.data : null;
  if (next) delete next.desktopConnected;
  window.history.replaceState(next, "", window.location.pathname + window.location.search);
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
