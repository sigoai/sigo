import { readRelayOrigin } from "@sigo/relay/contract";

import { serviceChoiceStore } from "../storage/preferences-storage.ts";

// Welcome screen "official / custom Service": the official Service URL is injected at build time, while a self-hosted Service is entered by the user and saved locally.

/**
 * Official Service, injected at build time via EXPO_PUBLIC_SIGO_SERVICE_ORIGIN; dev builds may use http://127.0.0.1.
 * When unconfigured, only self-hosted Services can be used.
 */
export const officialService: URL | undefined = readRelayOrigin(
  process.env.EXPO_PUBLIC_SIGO_SERVICE_ORIGIN,
);

export function isOfficial(service: URL): boolean {
  return officialService?.origin === service.origin;
}

/** Last selected Service; falls back to the official Service if unset or unreadable. */
export function loadServiceChoice(origin = serviceChoiceStore.getState()): URL | undefined {
  return readRelayOrigin(origin) ?? officialService;
}

/** Use the build-time default after switching back to the official Service. */
export function saveServiceChoice(service: URL): void {
  serviceChoiceStore.setState(isOfficial(service) ? null : service.origin);
}
