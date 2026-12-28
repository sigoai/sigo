import { readRelayOrigin } from "@sigo/relay/contract";

import { pageOrigin } from "./page-location.ts";

function officialServiceOrigin(): string | undefined {
  if (import.meta.env.VITE_SIGO_OFFICIAL_RELEASE !== "1") {
    return import.meta.env.VITE_SIGO_OFFICIAL_SERVICE;
  }

  // TanStack Start prerenders this shell in Node before serving the same assets on both sites.
  const web = typeof window === "undefined" ? undefined : pageOrigin();
  switch (web) {
    case "https://sigo.sh":
      return "https://api.sigo.sh";
    case "https://staging.sigo.sh":
      return "https://api.staging.sigo.sh";
    default:
      return undefined;
  }
}

/** The official Service for this Web origin or the explicitly configured local build. */
export const officialService: URL | undefined = readRelayOrigin(officialServiceOrigin());

/**
 * Selected service from the URL: the root route already validates `?service=` (dropping invalid values).
 * When absent, embedded Desktop Web surfaces fall back to the host's configured Service, and browser pages
 * fall back to the official Service.
 */
export function selectedService(
  search: { service?: string | undefined },
  desktopHost?: { readonly serviceOrigin?: URL | undefined },
): URL | undefined {
  return readRelayOrigin(search.service) ?? desktopHost?.serviceOrigin ?? officialService;
}

export function isOfficial(service: URL): boolean {
  return officialService?.origin === service.origin;
}

function pageOfService(path: string, service: URL, web: string): string {
  const url = new URL(path, web);
  url.searchParams.set("service", service.origin);
  return url.href;
}

/** Home of the account on a given Web origin for a service (sign-in page or Bots). */
export function serviceHome(service: URL, web: string = pageOrigin()): string {
  return pageOfService("/", service, web);
}

/** My computers of the account. */
export function serviceComputers(service: URL): string {
  return pageOfService("/computers", service, pageOrigin());
}
