import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { parseJson } from "./http.ts";
import { accountIdentities } from "./schema.ts";

// Sign in with Apple pieces not covered by better-auth:
// - client_secret: Apple requires an ES256 JWT signed with the developer key (.p8), valid up to 6 months; signed on demand here instead of storing a long-lived secret.
// - iOS native sign-in: the app's identityToken proves identity only; the service also exchanges the authorization code for a refresh token so it can be revoked on account deletion.
// - Account deletion revocation: App Store Review Guideline 5.1.1(v) requires calling Apple's /auth/revoke when deleting an account.

const APPLE_ORIGIN = "https://appleid.apple.com";
const APPLE_TOKEN_URL = `${APPLE_ORIGIN}/auth/token`;
const APPLE_REVOKE_URL = `${APPLE_ORIGIN}/auth/revoke`;
/** Freshly signed client_secret is used only for the current request, so keep TTL short. */
const CLIENT_SECRET_TTL_SECONDS = 600;
const TIMEOUT_MS = 10_000;

export interface AppleConfig {
  /** Services ID for Web sign-in (better-auth clientId). */
  servicesId: string;
  /** iOS App bundle id: aud of the native identityToken and client_id when exchanging the native authorization code. */
  bundleId: string;
  teamId: string;
  keyId: string;
  /** PKCS#8 PEM of the developer key (.p8). */
  privateKey: string;
}

type Database = DrizzleD1Database<Record<string, unknown>>;

function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function encodeJson(value: unknown) {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

function pemBody(pem: string) {
  const body = pem
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "")
    .replace(/\\n/g, "")
    .replace(/\s+/g, "");
  return Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
}

/**
 * Apple client_secret: ES256 JWT with iss = Team ID, sub = client_id, aud = Apple, kid = developer key id.
 * WebCrypto ECDSA signatures are already in the r||s format required by JWS.
 */
export async function appleClientSecret(config: AppleConfig, clientId: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemBody(config.privateKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const iat = Math.floor(Date.now() / 1000);
  const input = `${encodeJson({ alg: "ES256", kid: config.keyId })}.${encodeJson({
    iss: config.teamId,
    iat,
    exp: iat + CLIENT_SECRET_TTL_SECONDS,
    aud: APPLE_ORIGIN,
    sub: clientId,
  })}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

const jwtClaimsSchema = z.looseObject({ sub: z.string().min(1), aud: z.string().min(1) });

/** Reads JWT sub and aud without signature verification: used only for tokens received directly from Apple over TLS or already verified by better-auth. */
function readClaims(token: string) {
  const payload = token.split(".")[1];
  if (!payload) return;
  try {
    const json: unknown = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(payload.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
          char.charCodeAt(0),
        ),
      ),
    );
    const parsed = jwtClaimsSchema.safeParse(json);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return;
  }
}

const tokenResponseSchema = z.object({
  refresh_token: z.string().min(1),
  id_token: z.string().min(1),
});

/** Exchanges an iOS native authorization code for Apple tokens (client_id is bundle id); returns undefined on failure. */
async function exchangeNativeCode(config: AppleConfig, code: string) {
  const response = await fetch(APPLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      client_id: config.bundleId,
      client_secret: await appleClientSecret(config, config.bundleId),
      code,
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) return;
  const parsed = tokenResponseSchema.safeParse(await response.json());
  if (!parsed.success) return;
  const claims = readClaims(parsed.data.id_token);
  if (!claims) return;
  return { refreshToken: parsed.data.refresh_token, sub: claims.sub };
}

/** Request body for `POST /api/auth/apple/native-sign-in` (`appleNativeSignInSchema` in contract). */
export interface NativeSignIn {
  identityToken: string;
  nonce: string;
  authorizationCode: string;
  givenName?: string | undefined;
  familyName?: string | undefined;
}

/**
 * iOS native sign-in: first exchanges the authorization code for a refresh token and verifies it belongs to the same Apple user as identityToken,
 * then hands off to better-auth's idToken sign-in (verifies signature, aud, nonce), and encrypts and stores the refresh token on that identity.
 * Leaves no session behind if any step fails.
 */
export async function signInNatively(
  config: AppleConfig,
  input: NativeSignIn,
  signIn: (body: unknown) => Promise<Response>,
  store: (sub: string, refreshToken: string) => Promise<boolean>,
  revokeSession: (token: string) => Promise<void>,
): Promise<Response> {
  const claimed = readClaims(input.identityToken);
  const exchanged = claimed && (await exchangeNativeCode(config, input.authorizationCode));
  if (!claimed || !exchanged) return Response.json({ code: "INVALID_TOKEN" }, { status: 401 });
  if (exchanged.sub !== claimed.sub) {
    await discard(config, exchanged.refreshToken);
    return Response.json({ code: "INVALID_TOKEN" }, { status: 401 });
  }
  const name =
    input.givenName || input.familyName
      ? {
          name: {
            ...(input.givenName && { firstName: input.givenName }),
            ...(input.familyName && { lastName: input.familyName }),
          },
        }
      : undefined;
  const response = await signIn({
    provider: "apple",
    idToken: { token: input.identityToken, nonce: input.nonce, ...(name && { user: name }) },
  });
  const text = await response.text();
  const signedIn = response.ok ? signInResponseSchema.safeParse(parseJson(text)) : undefined;
  const stored = signedIn?.success && (await store(claimed.sub, exchanged.refreshToken));
  if (!stored) {
    await discard(config, exchanged.refreshToken);
    if (signedIn?.success) await revokeSession(signedIn.data.token);
    if (!response.ok) return new Response(text, response);
    return new Response(null, { status: 500 });
  }
  return new Response(text, response);
}

/** Immediately revokes an exchanged refresh token that was not used so no grant remains on Apple's side. */
async function discard(config: AppleConfig, refreshToken: string) {
  try {
    await revoke(config, config.bundleId, refreshToken, "refresh_token");
  } catch {
    // Best-effort: sign-in has already failed; failing to revoke only leaves this token unused on Apple's side.
  }
}

const signInResponseSchema = z.object({ token: z.string().min(1) });

/** Stores the refresh token obtained from native sign-in on the matching Apple identity (encrypted with the same secret as better-auth). */
export async function storeAppleRefreshToken(
  db: Database,
  secret: string,
  sub: string,
  refreshToken: string,
): Promise<boolean> {
  const updated = await db
    .update(accountIdentities)
    .set({
      refreshToken: await symmetricEncrypt({ key: secret, data: refreshToken }),
      updatedAt: new Date(),
    })
    .where(
      and(eq(accountIdentities.providerId, "apple"), eq(accountIdentities.providerAccountId, sub)),
    )
    .returning({ id: accountIdentities.id });
  return updated.length > 0;
}

/** Apple revocation failed: account remains intact and the client prompts the user to retry later. */
export class AppleRevokeFailed extends Error {
  override name = "AppleRevokeFailed";
}

const revokeErrorSchema = z.object({ error: z.string() });

/**
 * Revokes tokens for all Apple identities of the account before deletion. client_id comes from the stored id_token aud
 * (Services ID for Web sign-in, bundle id for native sign-in), and the corresponding client's secret is used to revoke.
 * An already-invalid token (user disabled it in Apple ID settings) counts as revoked; other failures throw AppleRevokeFailed and abort deletion.
 */
export async function revokeAppleTokens(
  db: Database,
  secret: string,
  config: AppleConfig | undefined,
  accountId: string,
): Promise<void> {
  const identities = await db
    .select({
      refreshToken: accountIdentities.refreshToken,
      accessToken: accountIdentities.accessToken,
      idToken: accountIdentities.idToken,
    })
    .from(accountIdentities)
    .where(
      and(
        eq(accountIdentities.ownerAccountId, accountId),
        eq(accountIdentities.providerId, "apple"),
      ),
    );
  for (const identity of identities) {
    const stored = identity.refreshToken ?? identity.accessToken;
    if (!stored) continue;
    // Apple identity exists but Apple is not configured: cannot revoke, so do not silently delete the account.
    if (!config) throw new AppleRevokeFailed("Apple is not configured.");
    const clientId = identity.idToken ? readClaims(identity.idToken)?.aud : undefined;
    if (clientId !== config.servicesId && clientId !== config.bundleId)
      throw new AppleRevokeFailed("Unknown Apple client.");
    const token = await symmetricDecrypt({ key: secret, data: stored });
    await revoke(config, clientId, token, identity.refreshToken ? "refresh_token" : "access_token");
  }
}

/**
 * Calls Apple's /auth/revoke. Apple returning invalid_grant means the token is already invalid and counts as revoked;
 * network errors or other failures throw AppleRevokeFailed.
 */
async function revoke(
  config: AppleConfig,
  clientId: string,
  token: string,
  hint: "refresh_token" | "access_token",
) {
  let response: Response;
  try {
    response = await fetch(APPLE_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: await appleClientSecret(config, clientId),
        token,
        token_type_hint: hint,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new AppleRevokeFailed("Apple revoke unreachable.", { cause: error });
  }
  if (response.ok) return;
  const failure = revokeErrorSchema.safeParse(await response.json().catch(() => undefined));
  if (response.status === 400 && failure.success && failure.data.error === "invalid_grant") return;
  throw new AppleRevokeFailed(`Apple revoke failed with ${response.status}.`);
}
