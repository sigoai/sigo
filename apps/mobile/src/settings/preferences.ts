import { getItemAsync, setItemAsync } from "expo-secure-store";
import { useSyncExternalStore } from "react";

// Settings preferences stored on this phone (SecureStore, sharing the store with other local keys; see Storage Data Dictionary).
// Values are strictly "1" / "0"; falls back to defaults when unset or unreadable.

export interface Preferences {
  /**
   * Notification group "Done - notify only when away from computer": sent with push registration to each computer,
   * which filters according to its own away state. Stored once locally and attached on next registration. Default true.
   */
  doneOnlyWhenAway: boolean;
}

export const PREFERENCE_KEYS = {
  doneOnlyWhenAway: "sigo.push-done-only-when-away",
} as const satisfies Record<keyof Preferences, string>;

const DEFAULTS: Preferences = { doneOnlyWhenAway: true };

/** Narrow stored value to a boolean toggle; treat anything else (corrupt, legacy format) as the fallback default. */
export function readFlag(stored: string | null, fallback: boolean): boolean {
  if (stored === "1") return true;
  if (stored === "0") return false;
  return fallback;
}

let current: Preferences = DEFAULTS;
let loading: Promise<Preferences> | undefined;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

async function readStored(): Promise<Preferences> {
  const stored = await getItemAsync(PREFERENCE_KEYS.doneOnlyWhenAway).catch(() => null);
  return {
    doneOnlyWhenAway: readFlag(stored ?? null, DEFAULTS.doneOnlyWhenAway),
  };
}

/** Read storage once (and use in-memory value afterward); paths making decisions from preferences should await this instead of using pre-load defaults. */
export async function loadPreferences(): Promise<Preferences> {
  loading ??= readStored().then((stored) => {
    current = stored;
    notify();
    return current;
  });
  await loading;
  // Value may have changed after initial load: return current in-memory state, not the first read snapshot.
  return current;
}

/** Update a preference: update memory first (UI reflects immediately), then persist; revert memory and rethrow on write failure. */
export async function setPreference(key: keyof Preferences, value: boolean): Promise<void> {
  await loadPreferences();
  const previous = current[key];
  current = { ...current, [key]: value };
  notify();
  try {
    await setItemAsync(PREFERENCE_KEYS[key], value ? "1" : "0");
  } catch (error) {
    // Roll back only this key and only if unchanged since, so later writes are not overwritten.
    if (current[key] === value) {
      current = { ...current, [key]: previous };
      notify();
    }
    throw error;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void loadPreferences();
  return () => {
    listeners.delete(listener);
  };
}

/** Current preferences; returns defaults until storage load completes. */
export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribe, () => current);
}
