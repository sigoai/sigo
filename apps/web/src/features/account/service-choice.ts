import { readRelayOrigin } from "@sigo/relay/contract";

import { readLocalServiceMark } from "../environment/local-session.ts";
import { pageOrigin } from "./page-location.ts";

// Sign-in page "Official / Custom service": official service URL is injected at build time; self-hosted service is entered by the user.
// The currently selected service is kept only in the `?service=` query parameter, not persisted elsewhere, so refreshes and shared links point to the same service.

/** Official service; undefined on self-hosted Web when VITE_SIGO_OFFICIAL_SERVICE is unset. */
export const officialService: URL | undefined = readRelayOrigin(
  import.meta.env.VITE_SIGO_OFFICIAL_SERVICE,
);

/**
 * Selected service from the URL: the root route already validates `?service=` (dropping invalid values).
 * When absent, the local workbench page uses the service configured for this computer (written into the shell
 * by Companion), and other pages fall back to the official service. Account route guards, loaders, and pages
 * read from here rather than reading the URL at module load time.
 */
export function selectedService(search: { service?: string | undefined }): URL | undefined {
  return readRelayOrigin(search.service) ?? readLocalServiceMark() ?? officialService;
}

export function isOfficial(service: URL): boolean {
  return officialService?.origin === service.origin;
}

/** Account home page on a given Web origin for a service (sign-in page or "My computers"). */
export function serviceHome(service: URL, web: string = pageOrigin()): string {
  const url = new URL("/", web);
  url.searchParams.set("service", service.origin);
  return url.href;
}
