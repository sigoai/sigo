import { AccountApi, RelayOrigins, ServiceDiscoveryUnavailable } from "@sigo/accounts/client";
import { officialWebOriginForService } from "@sigo/accounts/contract";

// Relay origin discovery (ADR-0040): the Service (API) origin advertises its Relay origin in `/.well-known/sigo`.
// Discovery needs no Account session, so this module stays free of the session client.

/** Relay origins read from each Service's discovery document, kept for this app run; failed reads retry on the next call. */
const relayOrigins = new RelayOrigins((service) =>
  new AccountApi(service, { bearer: () => undefined }).readRelay(),
);

/**
 * Relay origin of the Service: Relay WebSockets and Live Preview URLs are built from it, never from the Service
 * origin. Throws ServiceDiscoveryUnavailable (from `@sigo/accounts/client`) when discovery cannot be read.
 */
export function readServiceRelay(service: URL, signal?: AbortSignal): Promise<URL> {
  return relayOrigins.get(service, signal);
}

/** Origin of the site that opens the pages of the Service. A self-hosted Service says which one it allows. */
export async function readServiceSite(service: URL, signal?: AbortSignal): Promise<string> {
  const official = officialWebOriginForService(service.origin);
  if (official) return official;
  const probe = await new AccountApi(service, { bearer: () => undefined }).probe(signal);
  if (!probe.ok) throw new ServiceDiscoveryUnavailable(probe.reason);
  return probe.metadata.web ?? service.origin;
}
