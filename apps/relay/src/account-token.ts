import { readPublicSigningKeys } from "@sigo/accounts/server";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import { z } from "zod";

import type { Database } from "./database.ts";

const jwksSchema = z.object({
  keys: z.array(z.looseObject({ kid: z.string(), kty: z.string(), alg: z.string() })),
});
const CACHE_TTL_MS = 60_000;
const REFRESH_INTERVAL_MS = 5_000;
const REFRESH_TIMEOUT_MS = 10_000;

interface VerificationKeys {
  ids: Set<string>;
  verify: ReturnType<typeof createLocalJWKSet>;
  expiresAt: number;
}

interface KeyCache {
  keys?: VerificationKeys;
  refreshing?: { completion: Promise<VerificationKeys | undefined>; expiresAt: number };
  nextRefreshAt: number;
}

const caches = new Map<string, KeyCache>();

async function readVerificationKeys(db: Database): Promise<VerificationKeys> {
  const jwks = jwksSchema.parse(await readPublicSigningKeys(db));
  return {
    ids: new Set(jwks.keys.map(({ kid }) => kid)),
    verify: createLocalJWKSet(jwks),
    expiresAt: Date.now() + CACHE_TTL_MS,
  };
}

function loadKeys(db: Database, serviceOrigin: string, kid: string, ctx: ExecutionContext) {
  let cache = caches.get(serviceOrigin);
  if (!cache) {
    cache = { nextRefreshAt: 0 };
    caches.set(serviceOrigin, cache);
  }
  const now = Date.now();
  const fresh = cache.keys && cache.keys.expiresAt > now ? cache.keys : undefined;
  if (fresh?.ids.has(kid)) return fresh;
  if (cache.refreshing && now < cache.refreshing.expiresAt) return cache.refreshing.completion;
  if (now < cache.nextRefreshAt) return fresh;
  cache.nextRefreshAt = now + REFRESH_INTERVAL_MS;
  // Keep D1 access in this invocation. Other requests await only the materialized
  // keys. The lifetime guard lets a later caller recover if this context is lost.
  const expiresAt = now + REFRESH_TIMEOUT_MS;
  const entry = cache;
  const completion = readVerificationKeys(db)
    .then((materialized) => {
      if (entry.refreshing?.completion !== completion) return;
      // A cold load of a known key leaves the refresh allowance available for
      // the first newly rotated key. An unknown-key lookup consumes it.
      if (!fresh && materialized.ids.has(kid)) entry.nextRefreshAt = 0;
      entry.keys = materialized;
      return materialized;
    })
    .catch(() => undefined)
    .finally(() => {
      if (entry.refreshing?.completion === completion) delete entry.refreshing;
    });
  entry.refreshing = { completion, expiresAt };
  ctx.waitUntil(completion);
  return completion;
}

/**
 * Verify an Account JWT locally against the API's published signing keys (ADR-0040).
 *
 * Relay reads the public keys from the shared D1 table instead of calling the API: the API already binds Relay's
 * `RelayControl`, so a Relay -> API binding would make the two Workers mutually dependent at deploy time, and
 * admission would fail whenever the API is down. Only public key material is read; private keys never leave the API.
 */
export async function verifyAccountToken(
  db: Database,
  serviceOrigin: string,
  token: string,
  cacheIn?: ExecutionContext,
): Promise<string | undefined> {
  try {
    const { kid, typ } = decodeProtectedHeader(token);
    // Better Auth issues Account JWTs without typ. Reject tokens typed for another purpose.
    if (!kid || (typ !== undefined && typ.toLowerCase() !== "jwt")) return;

    const jwks = cacheIn
      ? await loadKeys(db, serviceOrigin, kid, cacheIn)
      : await readVerificationKeys(db);
    if (!jwks?.ids.has(kid)) return;
    const { payload } = await jwtVerify(token, jwks.verify, {
      issuer: serviceOrigin,
      audience: serviceOrigin,
      requiredClaims: ["exp", "sub"],
    });
    return payload.sub;
  } catch {
    // Invalid credentials or an unreadable key set must never authorize an upgrade.
    return undefined;
  }
}
