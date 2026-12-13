import { SERVICE_METADATA_PATH, serviceMetadataSchema } from "@sigo/accounts/contract";
import { z } from "zod";

import { serviceKeySchema, type ServiceKey } from "../domain/bootstrap-grant.ts";

// Discovery of the linked Service: one `/.well-known/sigo` read yields both the Relay origin (where Host daemon connects,
// ADR-0040) and the JWKS URL whose signing keys verify BootstrapGrants. Both are cached per Service. Discovery is
// re-read when a stale entry is needed; signing keys are re-fetched when an unknown kid appears (key rotation). Each
// is refreshed at most once per REFRESH_INTERVAL_MS.

const TIMEOUT_MS = 10_000;
const REFRESH_INTERVAL_MS = 30_000;
const MAX_KEYS = 32;

const jwksSchema = z.object({ keys: z.array(z.looseObject({})).max(MAX_KEYS) });

/** The linked Service could not be discovered (network error, service error, or invalid metadata or JWKS). */
export class ServiceUnavailable extends Error {
  override name = "ServiceUnavailable";
}

interface Discovered {
  relay: URL;
  jwks: URL;
  fetchedAt: number;
}

interface SigningKeys {
  keys: ServiceKey[];
  fetchedAt: number;
}

const isFresh = (entry: { fetchedAt: number } | undefined) =>
  entry !== undefined && Date.now() - entry.fetchedAt < REFRESH_INTERVAL_MS;

async function getJson(url: URL, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { redirect: "error", signal });
  if (!response.ok) throw new ServiceUnavailable(`${url.pathname} ${response.status}`);
  return response.json();
}

async function discover(service: string, signal: AbortSignal): Promise<Discovered> {
  const metadata = serviceMetadataSchema.safeParse(
    await getJson(new URL(SERVICE_METADATA_PATH, service), signal),
  );
  if (!metadata.success) throw new ServiceUnavailable("Invalid service metadata.");
  const jwks = new URL(metadata.data.jwks);
  // Trust signing keys only from the linked service's own origin; metadata cannot delegate verification elsewhere.
  if (jwks.origin !== new URL(service).origin)
    throw new ServiceUnavailable("JWKS must be served by the linked service.");
  return { relay: new URL(metadata.data.relay), jwks, fetchedAt: Date.now() };
}

async function fetchKeys(jwks: URL, signal: AbortSignal): Promise<SigningKeys> {
  const parsed = jwksSchema.safeParse(await getJson(jwks, signal));
  if (!parsed.success) throw new ServiceUnavailable("Invalid JWKS.");
  const keys = parsed.data.keys.flatMap((key) => {
    const ed25519 = serviceKeySchema.safeParse(key);
    return ed25519.success ? [ed25519.data] : [];
  });
  return { keys, fetchedAt: Date.now() };
}

/** Runs a network read with the discovery timeout, mapping every failure to ServiceUnavailable. */
async function read<T>(
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    return await run(signal ? AbortSignal.any([signal, timeout]) : timeout);
  } catch (error) {
    if (error instanceof ServiceUnavailable) throw error;
    throw new ServiceUnavailable("Service unreachable.", { cause: error });
  }
}

export class ServiceDiscovery {
  readonly #discovered = new Map<string, Discovered>();
  readonly #keys = new Map<string, SigningKeys>();

  /** Relay origin advertised by the Service; throws ServiceUnavailable if discovery fails and no fresh entry is cached. */
  async relay(service: string, signal?: AbortSignal): Promise<URL> {
    return (await this.#discover(service, signal)).relay;
  }

  /** Finds the service signing key by kid; returns undefined if absent, or throws ServiceUnavailable if discovery fails. */
  async signingKey(
    service: string,
    kid: string,
    signal?: AbortSignal,
  ): Promise<ServiceKey | undefined> {
    const cached = this.#keys.get(service);
    const hit = cached?.keys.find((key) => key.kid === kid);
    if (hit) return hit;
    if (isFresh(cached)) return undefined;
    const { jwks } = await this.#discover(service, signal);
    const keys = await read(signal, (bounded) => fetchKeys(jwks, bounded));
    this.#keys.set(service, keys);
    return keys.keys.find((key) => key.kid === kid);
  }

  async #discover(service: string, signal: AbortSignal | undefined): Promise<Discovered> {
    const cached = this.#discovered.get(service);
    if (cached && isFresh(cached)) return cached;
    const discovered = await read(signal, (bounded) => discover(service, bounded));
    this.#discovered.set(service, discovered);
    return discovered;
  }
}
