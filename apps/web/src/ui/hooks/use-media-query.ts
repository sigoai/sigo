import * as React from "react";

const mediaQueryListCache = new Map<string, MediaQueryList>();

function getMediaQueryList(query: string) {
  if (typeof window === "undefined") return undefined;
  let mediaQueryList = mediaQueryListCache.get(query);
  if (!mediaQueryList) {
    mediaQueryList = window.matchMedia(query);
    mediaQueryListCache.set(query, mediaQueryList);
  }
  return mediaQueryList;
}

function subscribe(query: string, onStoreChange: () => void) {
  const mediaQueryList = getMediaQueryList(query);
  if (!mediaQueryList) return () => undefined;

  mediaQueryList.addEventListener("change", onStoreChange);
  return () => mediaQueryList.removeEventListener("change", onStoreChange);
}

function getServerSnapshot() {
  return false;
}

/** Reactive boolean for any media query; SSR snapshot is always false. Caches `MediaQueryList` per query string. */
export function useMediaQuery(query: string): boolean {
  // useSyncExternalStore requires a stable subscribe reference; otherwise it re-subscribes on every render.
  const subscribeToQuery = React.useCallback(
    (onStoreChange: () => void) => subscribe(query, onStoreChange),
    [query],
  );
  const getSnapshot = () => getMediaQueryList(query)?.matches ?? false;

  // oxlint-disable-next-line sigo/state -- The browser owns the matchMedia snapshot and change event.
  return React.useSyncExternalStore(subscribeToQuery, getSnapshot, getServerSnapshot);
}
