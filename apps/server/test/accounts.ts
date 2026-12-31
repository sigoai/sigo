// Test account fixtures: insert accounts and sessions directly into D1 and seed a static signing key without going through OAuth.
// Subsequent tests (grant delegation, device codes, Seam 2) use this for predictable accounts, Bearer sessions, and verifiable Account JWTs.
import { randomBytes, randomUUID } from "node:crypto";

import { symmetricEncrypt } from "better-auth/crypto";
import { importJWK, SignJWT, type JWK, type JWTPayload } from "jose";

import { TEST_AUTH_SECRET } from "./service.ts";

interface D1Like {
  prepare(query: string): { bind(...values: unknown[]): { run(): Promise<unknown> } };
}

/**
 * Static Ed25519 signing key for tests only. Once seeded into signing_keys, Account JWTs issued by the Service have a known kid and public key,
 * so verifiers (Relay, Host daemon tests) can check them directly with TEST_SIGNING_PUBLIC_JWK without fetching JWKS first.
 */
export const TEST_SIGNING_KEY_ID = "test-signing-key";
const privateJwk = {
  kty: "OKP",
  crv: "Ed25519",
  d: "LtI7XWlXGNKXSzfZ8JrCnh0UGhk3Kw2NQ8T5zodmBXA",
  x: "EuaZI-DdjJXkfDOzXWVGAoN8gjbPW6XK3sLUTLJMODk",
} as const satisfies JWK;
export const TEST_SIGNING_PUBLIC_JWK: JWK = {
  kty: privateJwk.kty,
  crv: privateJwk.crv,
  x: privateJwk.x,
};

export function testSigningPublicKey() {
  return importJWK({ ...TEST_SIGNING_PUBLIC_JWK, alg: "EdDSA" }, "EdDSA");
}

/**
 * Sign a JWT directly with the static signing key to simulate credentials that only appear if the Service is compromised or mis-signs (e.g., a grant issued for another account).
 * Only a Service whose signing_keys was seeded via seedSigningKey accepts this key in its JWKS.
 */
export async function signWithTestKey(payload: JWTPayload, typ: string) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "EdDSA", kid: TEST_SIGNING_KEY_ID, typ })
    .sign(await importJWK({ ...privateJwk, alg: "EdDSA" }, "EdDSA"));
}

/** Seed the static signing key; must be called before the Service signs its first JWT, otherwise it generates a random key. */
export async function seedSigningKey(d1: D1Like, secret = TEST_AUTH_SECRET) {
  const privateKey = JSON.stringify(
    await symmetricEncrypt({ key: secret, data: JSON.stringify(privateJwk) }),
  );
  await d1
    .prepare(
      "INSERT INTO signing_keys (id, public_key, private_key, alg, crv, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      TEST_SIGNING_KEY_ID,
      JSON.stringify(TEST_SIGNING_PUBLIC_JWK),
      privateKey,
      "EdDSA",
      "Ed25519",
      Date.now(),
    )
    .run();
}

export interface TestAccount {
  accountId: string;
  name: string;
  email: string;
  /** Bearer session token: `Authorization: Bearer <token>`. */
  sessionToken: string;
}

/** Create an account and a Bearer session. Pass a negative `expiresInMs` to get an expired session. */
export async function createTestAccount(
  d1: D1Like,
  input: {
    name?: string;
    email?: string;
    expiresInMs?: number;
    accountId?: string;
    appSession?: boolean;
    /** GitHub user who signs in to this account. An email alone does not lead into an account (ADR-0130). */
    github?: { id: number };
  } = {},
): Promise<TestAccount> {
  const accountId = input.accountId ?? randomUUID();
  const name = input.name ?? "test-account";
  const email = input.email ?? `${accountId}@accounts.test`;
  const now = Date.now();
  await d1
    .prepare(
      "INSERT INTO accounts (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
    )
    .bind(accountId, name, email, now, now)
    .run();
  if (input.github)
    await d1
      .prepare(
        "INSERT INTO account_identities (id, account_id, provider_id, provider_account_id, created_at, updated_at) VALUES (?, ?, 'github', ?, ?, ?)",
      )
      .bind(randomUUID(), accountId, String(input.github.id), now, now)
      .run();
  const sessionToken = await createTestSession(d1, accountId, input.expiresInMs, input.appSession);
  return { accountId, name, email, sessionToken };
}

/** Issue an additional session for an existing account, e.g., to simulate another device. */
export async function createTestSession(
  d1: D1Like,
  accountId: string,
  expiresInMs = 7 * 24 * 60 * 60 * 1000,
  appSession = true,
) {
  const token = randomBytes(24).toString("base64url");
  const now = Date.now();
  await d1
    .prepare(
      "INSERT INTO account_sessions (id, account_id, token, expires_at, created_at, updated_at, app_session) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(randomUUID(), accountId, token, now + expiresInMs, now, now, appSession ? 1 : 0)
    .run();
  return token;
}
