import { readRelayOrigin } from "@sigo/relay/contract";

import { readLocalServiceMark } from "../environment/local-session.ts";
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
 * When absent, the local workbench page uses the service configured for this computer (written into the shell
 * by Host daemon), and other pages fall back to the official service. Account route guards, loaders, and pages
 * read from here rather than reading the URL at module load time.
 */
export function selectedService(
  search: { service?: string | undefined },
  desktopHost?: { readonly serviceOrigin?: URL | undefined },
): URL | undefined {
  return (
    readRelayOrigin(search.service) ??
    desktopHost?.serviceOrigin ??
    readLocalServiceMark() ??
    officialService
  );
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
