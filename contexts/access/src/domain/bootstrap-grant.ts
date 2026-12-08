import { createHash, createPublicKey, verify } from "node:crypto";

import {
  BOOTSTRAP_GRANT_LIFETIME_SECONDS,
  BOOTSTRAP_GRANT_TYPE,
  bootstrapGrantClaimsSchema,
  deviceKeyThumbprintInput,
} from "@sigo/relay/contract";
import { z } from "zod";

import type { DeviceProof } from "../contract.ts";

// BootstrapGrant validation rules (ADR-0002): signed by the Service's signing key (Ed25519,
// published via JWKS), dedicated typ, iss matching the linked Service, sub matching the linked
// Account, aud matching this Environment, cnf bound to the device public key presenting the proof,
// and valid for 60s. Stateless checks only; jti replay is checked in AccessStore during redemption.

/** Allowed clock skew (seconds): Environment and Service clocks do not need tight sync. */
const CLOCK_SKEW_SECONDS = 30;

const headerSchema = z.object({
  alg: z.literal("EdDSA"),
  typ: z.literal(BOOTSTRAP_GRANT_TYPE),
  kid: z.string().min(1).max(256),
});

/** Ed25519 public key in JWKS (default key type of the better-auth jwt plugin). */
export const serviceKeySchema: z.ZodObject<{
  kid: z.ZodString;
  kty: z.ZodLiteral<"OKP">;
  crv: z.ZodLiteral<"Ed25519">;
  x: z.ZodString;
}> = z.object({
  kid: z.string(),
  kty: z.literal("OKP"),
  crv: z.literal("Ed25519"),
  x: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export type ServiceKey = z.infer<typeof serviceKeySchema>;

export interface GrantExpectation {
  /** Origin of the Service linked to this Environment, i.e., grant `iss`. */
  issuer: string;
  /** ID of the Account linked to this Environment, i.e., grant `sub`. */
  accountId: string;
  environmentId: string;
  /** Current time (seconds). */
  now: number;
}

export interface AcceptedGrant {
  jti: string;
  /** Expiry timestamp (ms), until which the used jti record is retained. */
  expiresAt: number;
  generation?: string;
}

function decodeJson(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
}

/** Grant `kid`; returns undefined if malformed. */
export function grantKeyId(grant: string): string | undefined {
  const [header] = grant.split(".");
  const parsed = headerSchema.safeParse(header && decodeJson(header));
  return parsed.success ? parsed.data.kid : undefined;
}

/** RFC 7638 thumbprint of the device public key, matched against the grant's `cnf.jkt`. */
export function deviceKeyThumbprint(key: DeviceProof["key"]): string {
  return createHash("sha256").update(deviceKeyThumbprintInput(key)).digest("base64url");
}

/** Verify signature and validate all claims; returns undefined on any mismatch (fail closed). */
export function verifyBootstrapGrant(
  grant: string,
  key: ServiceKey,
  device: DeviceProof["key"],
  expected: GrantExpectation,
): AcceptedGrant | undefined {
  const parts = grant.split(".");
  if (parts.length !== 3) return;
  const [header = "", payload = "", signature = ""] = parts;
  const head = headerSchema.safeParse(decodeJson(header));
  if (!head.success || head.data.kid !== key.kid) return;
  try {
    const publicKey = createPublicKey({
      key: { kty: key.kty, crv: key.crv, x: key.x },
      format: "jwk",
    });
    if (
      !verify(
        null,
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature, "base64url"),
      )
    )
      return;
  } catch {
    // Invalid public key or signature encoding: treat as verification failure.
    return;
  }
  const claims = bootstrapGrantClaimsSchema.safeParse(decodeJson(payload));
  if (!claims.success) return;
  const { iss, sub, aud, jti, iat, exp, cnf } = claims.data;
  const { now } = expected;
  if (
    iss !== expected.issuer ||
    sub !== expected.accountId ||
    aud !== expected.environmentId ||
    cnf.jkt !== deviceKeyThumbprint(device) ||
    exp <= now - CLOCK_SKEW_SECONDS ||
    iat > now + CLOCK_SKEW_SECONDS ||
    exp - iat > BOOTSTRAP_GRANT_LIFETIME_SECONDS
  )
    return;
  const generation = claims.data.link_generation;
  return { jti, expiresAt: (exp + CLOCK_SKEW_SECONDS) * 1000, ...(generation && { generation }) };
}
