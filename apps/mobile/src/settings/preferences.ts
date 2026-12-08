import { useStore } from "@sigo/state/react";
import { useMemo } from "react";

import { pushPreferenceStore } from "../storage/preferences-storage.ts";

export interface Preferences {
  /**
   * Notification group "Done - notify only when away from computer": sent with push registration to each computer,
   * which filters according to its own away state. Stored once locally and attached on next registration. Default true.
   */
  doneOnlyWhenAway: boolean;
}

export function loadPreferences(): Preferences {
  return { doneOnlyWhenAway: pushPreferenceStore.getState() };
}

export async function setPreference(_key: keyof Preferences, value: boolean): Promise<void> {
  pushPreferenceStore.setState(value);
}

export function usePreferences(): Preferences {
  const doneOnlyWhenAway = useStore(pushPreferenceStore, (value) => value);
  return useMemo(() => ({ doneOnlyWhenAway }), [doneOnlyWhenAway]);
}
