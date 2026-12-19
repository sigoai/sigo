import type { CloudClientOptions } from "@sigo/cloud-environments/client";

import { readAccountBearerToken } from "../account/account-api.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";
import {
  canUseWebLease,
  getWebAccessLease,
  type WebAccessLease,
} from "../security/access-scopes.ts";

export function snapshotLease(service: URL | undefined, environmentId: string) {
  return service && getWebAccessLease({ origin: service.origin, environmentId });
}

/** Access fence for snapshot reads: true while the Web access lease is still usable. */
export function leaseLive(lease: WebAccessLease): () => boolean {
  return () => canUseWebLease(lease);
}

/** Build `CloudClientOptions` for either browser (Bearer token) or Desktop Web surfaces (bridged Account JWT). */
export function resolveCloudClientOptions(
  workbench: Pick<EnvironmentSession, "service">,
  desktopHost?: DesktopHost,
): CloudClientOptions | undefined {
  const { service } = workbench;
  if (!service) return undefined;
  if (desktopHost) {
    const authFetch = desktopHost.authenticatedFetch(service);
    return {
      serviceOrigin: service.origin,
      bearerToken: "desktop-host-bridged",
      fetch: (input, init) => authFetch(new Request(input, init)),
    };
  }
  const bearerToken = readAccountBearerToken(service);
  if (!bearerToken) return undefined;
  return {
    serviceOrigin: service.origin,
    bearerToken,
  };
}
