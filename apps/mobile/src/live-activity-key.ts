import { liveActivityKeySchema, type LiveActivityKey } from "@sigo/notifications/contract";
import { AESEncryptionKey, randomUUID } from "expo-crypto";
import { AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, getItemAsync, setItemAsync } from "expo-secure-store";
import { Platform } from "react-native";

import { LiveActivityNative } from "../modules/live-activity/index.ts";

// Account-level installation ID and display key for Live Activities (SIGO-82). Push credentials (SIGO-83)
// on iPhones that support Live Activities share this installation ID, so it lives in its own module to
// avoid circular imports between push credentials and Live Activity sync.

/** Installation ID and display key are read/written only in the app; the App Group file is the copy for the Widget. */
const storage = { keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const INSTALLATION_SLOT = "sigo.live-activity.installation";
const KEY_SLOT = "sigo.live-activity.display-key";

export function native(): typeof LiveActivityNative | undefined {
  if (Platform.OS !== "ios" || !LiveActivityNative?.isSupported()) return;
  return LiveActivityNative;
}

let preparing: Promise<LiveActivityKey | undefined> | undefined;

/**
 * Live Activity registration for this phone: undefined when unsupported (Android, below iOS 17.2, or disabled by user).
 * Generates the installation ID and display key on first call; rewrites the key to the App Group file every time
 * (to restore it after reinstall or file loss).
 */
export function liveActivityKey(): Promise<LiveActivityKey | undefined> {
  preparing ??= (async () => {
    const module = native();
    if (!module) return;
    let [installation, displayKey] = await Promise.all([
      getItemAsync(INSTALLATION_SLOT, storage),
      getItemAsync(KEY_SLOT, storage),
    ]);
    const stored = liveActivityKeySchema.safeParse({ installation, displayKey });
    if (!stored.success) {
      installation = randomUUID();
      displayKey = await (await AESEncryptionKey.generate()).encoded("base64");
      await setItemAsync(KEY_SLOT, displayKey, storage);
      await setItemAsync(INSTALLATION_SLOT, installation, storage);
    }
    const key = liveActivityKeySchema.parse({ installation, displayKey });
    await module.writeDisplayKey(key.installation, key.displayKey);
    return key;
  })().catch(() => {
    preparing = undefined;
    return undefined;
  });
  return preparing;
}
