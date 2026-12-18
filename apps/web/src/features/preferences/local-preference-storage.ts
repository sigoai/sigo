import type { SyncKeyValueStorage } from "@sigo/state";

function browserStorage(): Storage {
  if (typeof window === "undefined") throw new Error("Browser storage is unavailable");
  return localStorage;
}

function tabStorage(): Storage {
  if (typeof window === "undefined") throw new Error("Browser storage is unavailable");
  return sessionStorage;
}

/** State of one browser tab: survives a reload, never reaches other tabs, and ends with the tab. */
export const tabPreferenceStorage: SyncKeyValueStorage = {
  getItem: (key) => tabStorage().getItem(key),
  setItem: (key, value) => tabStorage().setItem(key, value),
  removeItem: (key) => tabStorage().removeItem(key),
};

/** Storage events follow writes from other renderers and clear events from the same origin. */
export const localPreferenceStorage: SyncKeyValueStorage = {
  getItem: (key) => browserStorage().getItem(key),
  setItem: (key, value) => browserStorage().setItem(key, value),
  removeItem: (key) => browserStorage().removeItem(key),
  subscribe(key, listener) {
    if (typeof window === "undefined") return () => undefined;
    const change = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key) return;
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      listener();
    };
    window.addEventListener("storage", change);
    return () => window.removeEventListener("storage", change);
  },
};
