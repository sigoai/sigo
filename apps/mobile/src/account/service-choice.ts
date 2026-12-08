import { readRelayOrigin } from "@sigo/relay/contract";
import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";

// Welcome screen "official / custom Service": the official Service URL is injected at build time, while a self-hosted Service is entered by the user and saved locally.

/**
 * Official Service, injected at build time via EXPO_PUBLIC_SIGO_SERVICE_ORIGIN; dev builds may use http://127.0.0.1.
 * When unconfigured, only self-hosted Services can be used.
 */
export const officialService: URL | undefined = readRelayOrigin(
  process.env.EXPO_PUBLIC_SIGO_SERVICE_ORIGIN,
);

const SERVICE_KEY = "sigo.service";

export function isOfficial(service: URL): boolean {
  return officialService?.origin === service.origin;
}

/** Last selected Service; falls back to the official Service if unset or unreadable. */
export async function loadServiceChoice(): Promise<URL | undefined> {
  const stored = await getItemAsync(SERVICE_KEY).catch(() => null);
  return readRelayOrigin(stored) ?? officialService;
}

/** Remembers the selected Service; clears the stored override when switching back to official so it tracks the build-time URL. */
export async function saveServiceChoice(service: URL): Promise<void> {
  if (isOfficial(service)) await deleteItemAsync(SERVICE_KEY);
  else await setItemAsync(SERVICE_KEY, service.origin);
}
