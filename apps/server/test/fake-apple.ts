// Sign in with Apple fake: acts as a Miniflare outboundService to intercept Worker requests to appleid.apple.com.
// Implements the endpoints used by better-auth's Apple provider and Sigo's revocation handler: JWKS, token exchange, and token revocation.
// Validates client_secret per Apple's rules: ES256, kid matching developer key ID, iss = Team ID, aud = Apple, sub = client_id.
import { generateKeyPairSync, randomUUID } from "node:crypto";

import { exportJWK, importSPKI, jwtVerify, SignJWT } from "jose";

export const APPLE_AUTHORIZE_URL = "https://appleid.apple.com/auth/authorize";
const APPLE_ISSUER = "https://appleid.apple.com";

/** Apple configuration for the test service: Web uses Services ID, iOS native uses bundle ID, sharing one developer key. */
export const APPLE_SERVICES_ID = "test.sigo.web";
export const APPLE_BUNDLE_ID = "test.sigo.app";
export const APPLE_TEAM_ID = "TEAM123456";
export const APPLE_KEY_ID = "KEY1234567";

const developerKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
const developerPublicKey = importSPKI(
  developerKey.publicKey.export({ type: "spki", format: "pem" }),
  "ES256",
);

/** Bindings for startService to enable Sign in with Apple (developer private key is PKCS#8 PEM from .p8). */
export const APPLE_BINDINGS: Record<string, string> = {
  APPLE_CLIENT_ID: APPLE_SERVICES_ID,
  APPLE_APP_BUNDLE_IDENTIFIER: APPLE_BUNDLE_ID,
  APPLE_TEAM_ID,
  APPLE_KEY_ID,
  APPLE_PRIVATE_KEY: developerKey.privateKey.export({ type: "pkcs8", format: "pem" }),
};

export interface FakeAppleUser {
  sub: string;
  email: string;
}

export const DEFAULT_APPLE_USER: FakeAppleUser = {
  sub: "001234.apple-user.0042",
  email: "ada@privaterelay.appleid.test",
};

export interface RevokeCall {
  clientId: string;
  token: string;
  tokenTypeHint: string | null;
}

/** Revocation endpoint response behavior: normal 200, or simulated Apple rejection/outage. */
export type RevokeBehavior = "ok" | "invalid_grant" | "invalid_client" | "unavailable";

interface Grant {
  clientId: string;
  nonce: string | undefined;
}

/** Apple id_token signing key (RS256); RSA keygen is slow, so all fakes share one key. */
const signingKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = "apple-test-key";

export function fakeApple(user: FakeAppleUser = DEFAULT_APPLE_USER) {
  const codes = new Map<string, Grant>();
  const refreshTokens = new Map<string, string>();
  const revoked: RevokeCall[] = [];
  let revokeBehavior: RevokeBehavior = "ok";
  let withholdEmail = false;

  async function idToken(clientId: string, nonce: string | undefined) {
    const email = withholdEmail ? {} : { email: user.email, email_verified: "true" };
    return new SignJWT({ ...email, ...(nonce && { nonce }) })
      .setProtectedHeader({ alg: "RS256", kid })
      .setIssuer(APPLE_ISSUER)
      .setAudience(clientId)
      .setSubject(user.sub)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(signingKey.privateKey);
  }

  /** Validate client_secret per Apple's rules and return its sub (client_id), or undefined if invalid. */
  async function clientOf(form: URLSearchParams) {
    const clientId = form.get("client_id");
    const secret = form.get("client_secret");
    if (!clientId || !secret) return;
    try {
      const { payload, protectedHeader } = await jwtVerify(secret, await developerPublicKey, {
        issuer: APPLE_TEAM_ID,
        audience: APPLE_ISSUER,
        subject: clientId,
        algorithms: ["ES256"],
      });
      if (protectedHeader.kid !== APPLE_KEY_ID || typeof payload.exp !== "number") return;
      return clientId;
    } catch {
      return;
    }
  }

  return {
    user,
    revoked,
    setRevokeBehavior(behavior: RevokeBehavior) {
      revokeBehavior = behavior;
    },
    /** Omit email from subsequent id_tokens: on real devices, native identityToken may omit email after prior authorization (e.g. Web sign-in). */
    withholdEmail() {
      withholdEmail = true;
    },
    /** Simulate user approval on the Apple authorization page (Web): issue an auth code bound to the URL's client_id and nonce. */
    authorize(authorizeUrl: URL) {
      const code = "c" + randomUUID().replaceAll("-", "");
      codes.set(code, {
        clientId: authorizeUrl.searchParams.get("client_id") ?? "",
        nonce: authorizeUrl.searchParams.get("nonce") ?? undefined,
      });
      return code;
    },
    /** Simulate iOS native authorization: the app receives an identityToken and authorizationCode (client_id is the bundle ID). */
    async authorizeNative(nonce: string, clientId = APPLE_BUNDLE_ID) {
      const code = "c" + randomUUID().replaceAll("-", "");
      codes.set(code, { clientId, nonce });
      return { identityToken: await idToken(clientId, nonce), authorizationCode: code };
    },
    /** Issue an identityToken for a different Apple user (mismatched sub during token exchange). */
    async foreignIdToken(nonce: string) {
      return fakeApple({ sub: "009999.someone-else", email: "eve@example.test" })
        .authorizeNative(nonce)
        .then((value) => value.identityToken);
    },
    async outbound(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.href === `${APPLE_ISSUER}/auth/keys`) {
        const jwk = await exportJWK(signingKey.publicKey);
        return Response.json({ keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] });
      }
      if (url.href === `${APPLE_ISSUER}/auth/token` && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        const clientId = await clientOf(form);
        if (!clientId) return Response.json({ error: "invalid_client" }, { status: 400 });
        const code = form.get("code") ?? "";
        const grant = codes.get(code);
        if (form.get("grant_type") !== "authorization_code" || grant?.clientId !== clientId)
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        codes.delete(code);
        const refresh = "r" + randomUUID().replaceAll("-", "");
        refreshTokens.set(refresh, clientId);
        return Response.json({
          access_token: "a" + randomUUID().replaceAll("-", ""),
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: refresh,
          id_token: await idToken(clientId, grant.nonce),
        });
      }
      if (url.href === `${APPLE_ISSUER}/auth/revoke` && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        const clientId = await clientOf(form);
        if (revokeBehavior === "unavailable") return new Response(null, { status: 503 });
        if (!clientId || revokeBehavior === "invalid_client")
          return Response.json({ error: "invalid_client" }, { status: 400 });
        if (revokeBehavior === "invalid_grant")
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        const token = form.get("token") ?? "";
        revoked.push({ clientId, token, tokenTypeHint: form.get("token_type_hint") });
        refreshTokens.delete(token);
        return new Response(null, { status: 200 });
      }
      return new Response(null, { status: 404 });
    },
    /** Refresh tokens still active (not revoked) on Apple's side, paired with the client_id that issued them. */
    liveRefreshTokens() {
      return [...refreshTokens].map(([token, clientId]) => ({ token, clientId }));
    },
  };
}
