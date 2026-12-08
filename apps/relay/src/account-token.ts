import { readPublicSigningKeys } from "@sigo/accounts/server";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import { z } from "zod";

import type { Database } from "./database.ts";

const jwksSchema = z.object({
  keys: z.array(z.looseObject({ kid: z.string(), kty: z.string(), alg: z.string() })),
});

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
): Promise<string | undefined> {
  try {
    const { kid, typ } = decodeProtectedHeader(token);
    // Better Auth issues Account JWTs without typ. Reject tokens typed for another purpose.
    if (!kid || (typ !== undefined && typ.toLowerCase() !== "jwt")) return;

    const jwks = jwksSchema.parse(await readPublicSigningKeys(db));
    const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), {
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
