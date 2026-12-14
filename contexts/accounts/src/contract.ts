import {
  accountEnvironmentsSchema,
  readRelayOrigin,
  type AccountEnvironments,
} from "@sigo/relay/contract";
import { z } from "zod";

import { PERSONAL_ACCESS_TOKEN_PATTERN } from "./personal-access-token.ts";

/** Mount path for better-auth; OAuth callbacks live at `${ACCOUNT_AUTH_PATH}/callback/<provider>`. */
export const ACCOUNT_AUTH_PATH = "/api/auth";
export const SERVICE_METADATA_PATH = "/.well-known/sigo";
/** Web starts sign-in via top-level navigation so cross-origin fetch does not lose the OAuth state cookie. */
export const WEB_SIGN_IN_PATH = "/v1/web/sign-in";
/** After sign-in completes, the service returns a one-time handoff token in the Web URL fragment (`#handoff=`). */
export const WEB_HANDOFF_PATH = "/v1/web/handoff";
/** Version 2 adds the required `relay` origin (ADR-0040); version 1 documents are not supported. */
export const SERVICE_METADATA_VERSION = 2;
/** Query parameter at Web sign-in start: page origin to return to after sign-in (used by local workbench pages; defaults to SIGO_WEB_ORIGIN). */
export const WEB_SIGN_IN_ORIGIN_PARAM = "origin";

/**
 * Loopback origin (RFC 8252 §7.3): `http://127.0.0.1` or `http://localhost` on any port. Local workbench pages are hosted
 * by Host daemon on a loopback port (ADR-0014) that may vary per run, so validate by host without pinning a port. Accepts only canonical origin strings.
 */
export function isLoopbackOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return (
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
    url.origin === origin
  );
}

/** Browser origins accepted by the service: the configured Web origin (SIGO_WEB_ORIGIN) or loopback origins (local workbench pages). */
export function isAllowedWebOrigin(
  webOrigin: string | undefined,
  origin: string | null | undefined,
): boolean {
  return (
    typeof origin === "string" &&
    ((webOrigin !== undefined && webOrigin !== "" && origin === webOrigin) ||
      isLoopbackOrigin(origin))
  );
}

export const accountProviderSchema: z.ZodEnum<{
  github: "github";
  google: "google";
  apple: "apple";
}> = z.enum(["github", "google", "apple"]);
export type AccountProvider = z.infer<typeof accountProviderSchema>;

/** `/.well-known/sigo`: clients use this to confirm a service URL is usable, list sign-in providers, and locate JWKS. */
export const serviceMetadataSchema: z.ZodObject<{
  service: z.ZodLiteral<"sigo">;
  version: z.ZodNumber;
  providers: z.ZodArray<typeof accountProviderSchema>;
  jwks: z.ZodURL;
  web: z.ZodOptional<z.ZodURL>;
  relay: z.ZodURL;
}> = z.object({
  service: z.literal("sigo"),
  version: z.number().int().positive(),
  providers: z.array(accountProviderSchema),
  jwks: z.url(),
  /** Web origin allowed to sign in to the service (SIGO_WEB_ORIGIN): omitted when self-hosted without Web. */
  web: z.url().optional(),
  /**
   * Relay origin for Environment WebSockets and the Live Preview proxy (ADR-0040). The official Service uses a separate
   * origin; a self-hosted Service sets it to its own origin. Clients build every transport URL from this value, so it
   * must be a bare origin accepted by `readRelayOrigin` (https, or http://127.0.0.1 for local development).
   */
  relay: z.url().refine((value) => readRelayOrigin(value)?.origin === value),
});
export type ServiceMetadata = z.infer<typeof serviceMetadataSchema>;

/** Evaluation result for `/.well-known/sigo` when switching services; clients translate failure reasons into UI copy. */
export type ServiceCheck =
  | { ok: true; metadata: ServiceMetadata }
  /** Not a Sigo service (404, webpage, or unrelated JSON). */
  | { ok: false; reason: "not_sigo" }
  /** Service is newer than the client and metadata version is unrecognized. */
  | { ok: false; reason: "unsupported_version" }
  /** Service-declared origin (SIGO_SERVICE_ORIGIN) differs from the entered URL: token verification and sign-in callbacks would fail. */
  | { ok: false; reason: "origin_mismatch"; declared: string }
  /** Service only allows sign-in from a different Web origin (SIGO_WEB_ORIGIN), or has no Web origin configured. */
  | { ok: false; reason: "web_not_allowed"; web?: string | undefined }
  /** Service has no sign-in providers configured (missing OAuth credentials). */
  | { ok: false; reason: "no_providers" };

/**
 * Checks whether `service` metadata allows switching to it. `webOrigin` is the current page's origin; mobile and desktop do not use CORS and omit it.
 * Metadata is external input, so this also validates it against the schema.
 */
export function checkServiceMetadata(
  service: URL,
  body: unknown,
  webOrigin?: string,
): ServiceCheck {
  const version = z.object({ service: z.literal("sigo"), version: z.number() }).safeParse(body);
  if (!version.success) return { ok: false, reason: "not_sigo" };
  if (version.data.version !== SERVICE_METADATA_VERSION)
    return { ok: false, reason: "unsupported_version" };
  const parsed = serviceMetadataSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "not_sigo" };
  const metadata = parsed.data;
  const declared = new URL(metadata.jwks).origin;
  if (declared !== service.origin) return { ok: false, reason: "origin_mismatch", declared };
  // Local workbench pages run on a loopback origin: the service always accepts loopback origins regardless of its registered Web origin.
  const allowedWeb = metadata.web ? new URL(metadata.web).origin : undefined;
  if (webOrigin !== undefined && !isAllowedWebOrigin(allowedWeb, webOrigin))
    return {
      ok: false,
      reason: "web_not_allowed",
      ...(allowedWeb !== undefined && { web: allowedWeb }),
    };
  if (metadata.providers.length === 0) return { ok: false, reason: "no_providers" };
  return { ok: true, metadata };
}

/** Subset of `GET /api/auth/get-session` used by clients; returns null when signed out or expired. */
export const accountSessionSchema: z.ZodNullable<
  z.ZodObject<{
    user: z.ZodObject<{
      id: z.ZodString;
      name: z.ZodString;
      email: z.ZodString;
      image: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    }>;
    session: z.ZodObject<{ expiresAt: z.ZodCoercedDate }>;
  }>
> = z
  .object({
    user: z.object({
      id: z.string(),
      name: z.string(),
      email: z.string(),
      image: z.string().nullable().optional(),
    }),
    session: z.object({ expiresAt: z.coerce.date() }),
  })
  .nullable();
export type AccountSession = z.infer<typeof accountSessionSchema>;

/** Sign-in result carried in the URL fragment when Web returns to the home page. */
export type WebHandoff = { kind: "token"; token: string } | { kind: "error" };

export function readWebHandoff(hash: string): WebHandoff | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("handoff");
  if (token && /^[A-Za-z0-9_-]{16,128}$/.test(token)) return { kind: "token", token };
  if (params.has("handoff") || params.has("error")) return { kind: "error" };
}

// ---- Mobile sign-in (@better-auth/expo): signs in via system browser, and the service hands the session back to the app via `sigo://` deep link. ----

/** Deep-link scheme of the mobile app (`scheme` in apps/mobile/app.json). */
export const MOBILE_SCHEME = "sigo";
/**
 * App origin: expoClient sends this in the `expo-origin` header to the account service (trusted origin; sign-in landing must stay under it),
 * and also sends it as the WebSocket Origin when opening Relay tunnels. Web pages cannot spoof this origin.
 */
export const MOBILE_APP_ORIGIN: string = `${MOBILE_SCHEME}://`;

// ---- "Add phone": one-time account sign-in handoff token embedded in a QR code. ----

/**
 * Paths under better-auth (prefixed with ACCOUNT_AUTH_PATH): desktop uses its Bearer session to `issue` a 5-minute one-time token,
 * phone `redeem`s it for a new session on the same account (Set-Cookie + set-auth-token), and desktop `cancel`s it when closing the QR code.
 */
export const ADD_DEVICE_LOGIN_PATH = "/add-device-login";
export const ADD_DEVICE_LOGIN_LIFETIME_MS: number = 5 * 60 * 1000;

/** Sign-in handoff token: base64url of 32 random bytes. */
export const addDeviceLoginTokenSchema: z.ZodString = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** Response from `issue`: token and expiration timestamp in milliseconds. */
export const addDeviceLoginSchema: z.ZodObject<{
  token: z.ZodString;
  expiresAt: z.ZodNumber;
}> = z.object({ token: addDeviceLoginTokenSchema, expiresAt: z.number().int() });
export type AddDeviceLogin = z.infer<typeof addDeviceLoginSchema>;

// ---- Device code sign-in (RFC 8628): `sigo login` displays a short code in the terminal and the user approves it on the Web confirmation page. ----

/** client_id used by `sigo login` when requesting a device code; the service accepts only this value. */
export const DEVICE_CLIENT_ID = "sigo-cli";
export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
/** Query parameter for the Web confirmation page: the service issues verification_uri_complete as `${Web}/device?service=...&user_code=...`. */
export const DEVICE_USER_CODE_PARAM = "user_code";

/** Response from `POST /api/auth/device/code` (RFC 8628 §3.2). */
export const deviceCodeSchema: z.ZodObject<{
  device_code: z.ZodString;
  user_code: z.ZodString;
  verification_uri: z.ZodURL;
  verification_uri_complete: z.ZodURL;
  expires_in: z.ZodNumber;
  interval: z.ZodNumber;
}> = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.url(),
  verification_uri_complete: z.url(),
  expires_in: z.number().int().positive(),
  interval: z.number().int().positive(),
});
export type DeviceCode = z.infer<typeof deviceCodeSchema>;

/** Success response from `POST /api/auth/device/token`: in standalone mode access_token is a Bearer session token. */
export const deviceTokenSchema: z.ZodObject<{
  access_token: z.ZodString;
  token_type: z.ZodLiteral<"Bearer">;
}> = z.object({ access_token: z.string().min(1), token_type: z.literal("Bearer") });

/** Error response from `POST /api/auth/device/token` (RFC 8628 §3.5); unknown error codes are treated as failures. */
export const deviceTokenErrorSchema: z.ZodObject<{ error: z.ZodString }> = z.object({
  error: z.string(),
});

/** Response from `GET /api/auth/device?user_code=`: current status of the short code, showing client_id to the claiming account. */
export const deviceReviewSchema: z.ZodObject<{
  status: z.ZodEnum<{ pending: "pending"; approved: "approved"; denied: "denied" }>;
  client_id: z.ZodOptional<z.ZodString>;
}> = z.object({
  status: z.enum(["pending", "approved", "denied"]),
  client_id: z.string().optional(),
});
export type DeviceReview = z.infer<typeof deviceReviewSchema>;

/** Short code is displayed as `XXXX-XXXX` in terminals; Web input accepts spaces, hyphens, and lowercase. */
export function formatUserCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

export function normalizeUserCode(input: string): string | undefined {
  const code = input.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{8}$/.test(code) ? code : undefined;
}

/** Failure response body from better-auth endpoints: stable error `code` (`message` copy is not used for branching). */
export const authErrorSchema: z.ZodObject<{ code: z.ZodString }> = z.object({ code: z.string() });

/**
 * Account deletion (`POST ${ACCOUNT_AUTH_PATH}/delete-user`) requires a session issued within one day;
 * returns 400 with this code when stale so the client prompts the user to sign in again before deleting.
 */
export const STALE_SESSION_CODE = "SESSION_EXPIRED";

// ---- Sign in with Apple: Web uses form_post callback; iOS native sends identityToken and authorization code to the service. ----

/**
 * iOS native Apple sign-in: `POST ${ACCOUNT_AUTH_PATH}${APPLE_NATIVE_SIGN_IN_PATH}`. The service exchanges the authorization code for a refresh token
 * (revoked on account deletion), then creates a session via better-auth's idToken sign-in; response matches the idToken branch of `/sign-in/social`.
 */
export const APPLE_NATIVE_SIGN_IN_PATH = "/apple/native-sign-in";

export const appleNativeSignInSchema: z.ZodObject<{
  identityToken: z.ZodString;
  nonce: z.ZodString;
  authorizationCode: z.ZodString;
  givenName: z.ZodOptional<z.ZodString>;
  familyName: z.ZodOptional<z.ZodString>;
}> = z.object({
  identityToken: z.string().min(1).max(8192),
  /** Raw nonce generated by the app; Apple receives its SHA-256 digest. */
  nonce: z.string().min(16).max(128),
  authorizationCode: z.string().min(1).max(1024),
  // Apple provides the user's name only on first authorization and omits it from identityToken.
  givenName: z.string().max(128).optional(),
  familyName: z.string().max(128).optional(),
});
export type AppleNativeSignIn = z.infer<typeof appleNativeSignInSchema>;

/**
 * Revoking Apple tokens failed before account deletion (e.g. Apple temporarily unavailable): 503 with this code; account remains intact and client prompts to retry later.
 */
export const APPLE_REVOKE_FAILED_CODE = "APPLE_REVOKE_FAILED";

/**
 * Account deletion (`POST ${ACCOUNT_AUTH_PATH}/delete-user`) is rejected with HTTP 409 and this code when the Account
 * still owns live Workspaces with other active members (ADR-0052). Each listed Workspace must be transferred (and accepted) or
 * deleted before the Account can be deleted.
 */
export const OWNED_WORKSPACES_REQUIRE_ACTION_CODE = "OWNED_WORKSPACES_REQUIRE_ACTION";

export const accountDeletionPendingTransferSchema: z.ZodObject<{
  id: z.ZodString;
  toAccountId: z.ZodString;
  toName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string(),
  toAccountId: z.string(),
  toName: z.string(),
  createdAt: z.number().int(),
});
export type AccountDeletionPendingTransfer = z.infer<typeof accountDeletionPendingTransferSchema>;

export const accountDeletionBlockingWorkspaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  key: z.ZodString;
  color: z.ZodString;
  version: z.ZodNumber;
  memberCount: z.ZodNumber;
  pendingTransfer: z.ZodNullable<typeof accountDeletionPendingTransferSchema>;
}> = z.object({
  id: z.string(),
  name: z.string(),
  key: z.string(),
  color: z.string(),
  version: z.number().int().positive(),
  memberCount: z.number().int().min(2),
  pendingTransfer: accountDeletionPendingTransferSchema.nullable(),
});
export type AccountDeletionBlockingWorkspace = z.infer<
  typeof accountDeletionBlockingWorkspaceSchema
>;

export const ownedWorkspacesRequireActionErrorSchema: z.ZodObject<{
  code: z.ZodLiteral<typeof OWNED_WORKSPACES_REQUIRE_ACTION_CODE>;
  workspaces: z.ZodArray<typeof accountDeletionBlockingWorkspaceSchema>;
}> = z.object({
  code: z.literal(OWNED_WORKSPACES_REQUIRE_ACTION_CODE),
  workspaces: z.array(accountDeletionBlockingWorkspaceSchema).min(1),
});
export type OwnedWorkspacesRequireActionErrorBody = z.infer<
  typeof ownedWorkspacesRequireActionErrorSchema
>;

/** `GET /api/auth/token` (Bearer session): signs an account JWT (15 min) that Relay checks to admit browser tunnels. */
export const accountTokenSchema: z.ZodObject<{ token: z.ZodString }> = z.object({
  token: z.string().max(4096),
});

// ---- Desktop sign-in (@better-auth/electron): signs in via system browser, returns authorization code via deep link, and desktop main process swaps PKCE verifier for a session. ----

/** Desktop app client_id in the electron plugin. */
export const DESKTOP_CLIENT_ID = "sigo-desktop";
/** Deep-link protocol registered by desktop (reverse-domain format required by the electron plugin). */
export const DESKTOP_PROTOCOL = "sh.sigo.desktop";
/** Address the system browser redirects back to after sign-in; authorization code is placed in fragment `#token=` so it stays out of server logs. */
export const DESKTOP_CALLBACK_URL: string = `${DESKTOP_PROTOCOL}:/auth/callback`;
/** Deep link triggered by `Try again` on `/desktop/connected` (`oauthFailed` state) to ask Desktop to start a fresh PKCE sign-in. */
export const DESKTOP_RETRY_URL: string = `${DESKTOP_PROTOCOL}:/auth/retry`;
/** Latest Sigo Desktop installer download page (shared by Web and Mobile across official and self-hosted Services). */
export const DESKTOP_DOWNLOAD_URL = "https://github.com/sigoai/sigo/releases/latest";
/** Desktop workbench protocol: renderer pages are served under `sigo-local://workbench/` (standard secure scheme registered by Electron). */
export const DESKTOP_WORKBENCH_SCHEME = "sigo-local";
export const DESKTOP_WORKBENCH_HOST = "workbench";
/**
 * WebSocket Origin when the desktop workbench renderer opens another environment under the account through Relay (SIGO-167, symmetric with `sigo://` on mobile):
 * webpages cannot produce this origin. Relay accepts only this exact canonical string rather than matching by scheme prefix.
 */
export const DESKTOP_WORKBENCH_ORIGIN: string = `${DESKTOP_WORKBENCH_SCHEME}://${DESKTOP_WORKBENCH_HOST}`;
/** Desktop opens `${DESKTOP_SIGN_IN_PATH}?state=&code_challenge=` (redirecting to Web `/login` to choose a provider) or `${DESKTOP_SIGN_IN_PATH}/<provider>?state=&code_challenge=` in the system browser to begin sign-in. */
export const DESKTOP_SIGN_IN_PATH = "/v1/desktop/sign-in";
/** Query parameters passed to Web `/login` when choosing a provider for Desktop sign-in. */
export const DESKTOP_SIGN_IN_STATE_PARAM = "desktop_state";
export const DESKTOP_SIGN_IN_CHALLENGE_PARAM = "code_challenge";
/** Optional display-only Computer name passed by Desktop on sign-in initiation and forwarded to Web `/login` (never used for trust decisions). */
export const DESKTOP_SIGN_IN_COMPUTER_PARAM = "computer";
/** Maximum length for Desktop display Computer name (matches Environment identity `COMPUTER_NAME_MAX_LENGTH`). */
export const DESKTOP_COMPUTER_NAME_MAX_LENGTH = 64;
/** Handoff page after OAuth callback: reads the authorization code written by the electron plugin on the service origin and redirects to Web Connected to Sigo (or deep-links directly when no Web origin is configured). */
export const DESKTOP_HANDOFF_PATH = "/v1/desktop/handoff";
/** Web landing route after Desktop sign-in completes in the system browser (decision 0104). */
export const DESKTOP_CONNECTED_PATH = "/desktop/connected";
/** CLI uses the same browser OAuth and PKCE exchange with an IPv4 loopback callback (RFC 8252). */
export const CLI_SIGN_IN_PATH = "/v1/cli/sign-in";
export const CLI_HANDOFF_PATH = "/v1/cli/handoff";
export const CLI_CALLBACK_PATH = "/auth/callback";

export function cliLoopbackOrigin(state: string): string | undefined {
  const portText = /^cli-([1-9][0-9]{0,4})-[A-Za-z0-9_-]{43}$/.exec(state)?.[1];
  if (!portText || Number(portText) > 65535) return;
  return new URL(`http://127.0.0.1:${portText}`).origin;
}

/** Desktop swaps authorization code + verifier for a session: `POST ${ACCOUNT_AUTH_PATH}${DESKTOP_TOKEN_PATH}`. */
export const DESKTOP_TOKEN_PATH = "/electron/token";
/** Web "Continue as" authorizes Desktop from an active Web Bearer session: `POST ${ACCOUNT_AUTH_PATH}${DESKTOP_AUTHORIZE_PATH}` (decision 0104). */
export const DESKTOP_AUTHORIZE_PATH = "/desktop/authorize";

/** state and code_challenge: base64url, sized to cover PKCE's 43-char challenge. */
export const desktopSignInParamSchema: z.ZodString = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

/** Display-only Computer name: trimmed, 1..64 chars, single line with no control characters. */
export const desktopComputerNameSchema: z.ZodString = z
  .string()
  .trim()
  .min(1)
  .max(DESKTOP_COMPUTER_NAME_MAX_LENGTH)
  // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point of this check
  .regex(/^[^\u0000-\u001f\u007f]+$/);

/** Request body for `POST ${ACCOUNT_AUTH_PATH}${DESKTOP_AUTHORIZE_PATH}`. */
export const desktopAuthorizeRequestSchema: z.ZodObject<{
  state: z.ZodString;
  code_challenge: z.ZodString;
}> = z.object({
  state: desktopSignInParamSchema,
  code_challenge: desktopSignInParamSchema,
});
export type DesktopAuthorizeRequest = z.infer<typeof desktopAuthorizeRequestSchema>;

/** Success response from `POST /api/auth/electron/token`: token is a Bearer session token. */
export const desktopTokenSchema: z.ZodObject<{
  token: z.ZodString;
  user: z.ZodObject<{ id: z.ZodString; name: z.ZodString; email: z.ZodString }>;
}> = z.object({
  token: z.string().min(1),
  user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
});

/** Result returned via deep link: authorization code with initial state (and chosen provider when available), or sign-in failure. */
export type DesktopHandoff =
  | { kind: "code"; code: string; state: string; provider?: AccountProvider }
  | { kind: "error" };

const desktopHandoffTokenSchema: z.ZodObject<{
  identifier: z.ZodString;
  state: z.ZodString;
}> = z.object({
  identifier: z.string().regex(/^[A-Za-z0-9]{16,128}$/),
  state: desktopSignInParamSchema,
});

export function decodePkceAuthorizationCode(
  token: string,
): z.infer<typeof desktopHandoffTokenSchema> | undefined {
  if (!/^[A-Za-z0-9_-]{16,1024}$/.test(token)) return;
  let decoded: unknown;
  try {
    const base64 = token.replace(/-/g, "+").replace(/_/g, "/");
    decoded = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))),
    );
  } catch {
    return;
  }
  const parsed = desktopHandoffTokenSchema.safeParse(decoded);
  if (parsed.success) return parsed.data;
}

/**
 * Parses deep link `sh.sigo.desktop:/auth/callback#token=<base64url(JSON{identifier,state})>`;
 * returns undefined if the link is not a desktop callback URL, and treats any malformed format as a failure.
 */
export function readDesktopHandoff(link: string): DesktopHandoff | undefined {
  const hashAt = link.indexOf("#");
  const base = hashAt < 0 ? link : link.slice(0, hashAt);
  if (base !== DESKTOP_CALLBACK_URL) return;
  const params = new URLSearchParams(hashAt < 0 ? "" : link.slice(hashAt + 1));
  const token = params.get("token");
  if (!token) return { kind: "error" };
  const parsed = decodePkceAuthorizationCode(token);
  if (!parsed) return { kind: "error" };
  const provider = accountProviderSchema.safeParse(params.get("provider"));
  return {
    kind: "code",
    code: parsed.identifier,
    state: parsed.state,
    ...(provider.success && { provider: provider.data }),
  };
}

/** Builds the Desktop callback deep link carrying an authorization code (and optional provider). */
export function buildDesktopCallbackUrl(token: string, provider?: AccountProvider): string {
  return `${DESKTOP_CALLBACK_URL}#token=${token}${provider ? `&provider=${provider}` : ""}`;
}

const desktopErrorCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** Normalizes an OAuth/sign-in error code for Desktop callback and Web handoff fragments. */
export function normalizeDesktopErrorCode(raw: string | null | undefined): string {
  const parsed = desktopErrorCodeSchema.safeParse(raw);
  return parsed.success ? parsed.data : "sign_in_failed";
}

/** Builds the Desktop callback deep link carrying a sign-in error so Desktop stops waiting. */
export function buildDesktopCallbackErrorUrl(error?: string | null): string {
  return `${DESKTOP_CALLBACK_URL}#error=${normalizeDesktopErrorCode(error)}`;
}

/** Validated unpadded base64url Desktop authorization code (`JSON({ identifier, state })`). */
export const desktopConnectedTokenSchema: z.ZodString = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,1024}$/)
  .refine((token) => readDesktopHandoff(buildDesktopCallbackUrl(token))?.kind === "code");

/** Response body from `POST ${ACCOUNT_AUTH_PATH}${DESKTOP_AUTHORIZE_PATH}`: same encoded Desktop authorization code format as OAuth handoff. */
export const desktopAuthorizeResponseSchema: z.ZodObject<{
  token: z.ZodString;
}> = z.object({
  token: desktopConnectedTokenSchema,
});
export type DesktopAuthorizeResponse = z.infer<typeof desktopAuthorizeResponseSchema>;

const webHandoffTokenPattern = /^[A-Za-z0-9_-]{16,128}$/;

/** Result carried in the URL fragment when Desktop sign-in lands on Web `/desktop/connected`. */
export type DesktopConnectedHandoff =
  | {
      kind: "code";
      token: string;
      deepLink: string;
      provider?: AccountProvider;
      /** One-time Web handoff token when issued alongside the Desktop code; omitted on Continue-as navigation. */
      webHandoff?: string;
      /** True when a Web handoff token was expected/present in the fragment but malformed or explicitly failed. */
      webHandoffFailed?: true;
    }
  | {
      kind: "error";
      error: string;
      deepLink: string;
    };

/** Parses the `/desktop/connected#...` URL fragment; returns undefined when the fragment is empty. */
export function readDesktopConnectedHandoff(hash: string): DesktopConnectedHandoff | undefined {
  const trimmed = hash.replace(/^#/, "");
  if (!trimmed) return undefined;
  const params = new URLSearchParams(trimmed);
  if (params.has("error")) {
    const error = normalizeDesktopErrorCode(params.get("error"));
    return { kind: "error", error, deepLink: buildDesktopCallbackErrorUrl(error) };
  }
  const token = params.get("token");
  if (!token || !desktopConnectedTokenSchema.safeParse(token).success) {
    const error = "sign_in_failed";
    return { kind: "error", error, deepLink: buildDesktopCallbackErrorUrl(error) };
  }
  const provider = accountProviderSchema.safeParse(params.get("provider"));
  const deepLink = buildDesktopCallbackUrl(token, provider.success ? provider.data : undefined);
  const rawWebHandoff = params.get("handoff");
  const webHandoff =
    rawWebHandoff && webHandoffTokenPattern.test(rawWebHandoff) ? rawWebHandoff : undefined;
  const webHandoffFailed =
    (params.has("handoff") && !webHandoff) || params.has("web_error") ? true : undefined;
  return {
    kind: "code",
    token,
    deepLink,
    ...(provider.success && { provider: provider.data }),
    ...(webHandoff && { webHandoff }),
    ...(webHandoffFailed && { webHandoffFailed }),
  };
}

/** Sign-in failure reason returned to the Desktop renderer over IPC. */
export const desktopSignInFailureSchema: z.ZodEnum<{
  sign_in_failed: "sign_in_failed";
  service_unreachable: "service_unreachable";
}> = z.enum(["sign_in_failed", "service_unreachable"]);
export type DesktopSignInFailure = z.infer<typeof desktopSignInFailureSchema>;

/** Desktop account state exposed by the main process over IPC; contains no credentials. */
export type DesktopAccountState =
  | { kind: "unavailable" }
  | {
      kind: "signed_out";
      /** Hostname of the Account Service ("Server"). */
      server: string;
      /** Whether this service is the default/official server. */
      official: boolean;
      providers: AccountProvider[];
      failed?: DesktopSignInFailure | undefined;
      /** Account on this Service already linked to this Computer (`sigo login` or prior desktop sign-in), even without a desktop Account session. */
      linked?: { server: string; accountName?: string | undefined } | undefined;
    }
  | {
      kind: "signing_in";
      /** Hostname of the Account Service ("Server"). */
      server: string;
      /** Whether this service is the default/official server. */
      official: boolean;
      /** Provider chosen upfront, if any; omitted when chosen on the login page in the system browser (decision 0080). */
      provider?: AccountProvider | undefined;
    }
  | {
      kind: "signed_in";
      account: { name: string; email: string; id?: string | undefined };
      serviceOrigin?: string | undefined;
      /** Sign-in provider; absent for sessions saved before upgrade or chosen in the system browser. */
      provider?: AccountProvider | undefined;
      /** Hostname of the Account Service ("Server"). */
      server: string;
      /** Whether this service is the default/official server. */
      official: boolean;
      /**
       * `environment_taken`: another Account holds this Computer. `key_changed`: this Account still holds an older record of
       * this Computer under a different key; removing it from My computers lets this Computer link again.
       */
      link: "linked" | "quota_reached" | "environment_taken" | "key_changed" | "failed";
      quota?: number | undefined;
      /** Account this Computer is linked to locally when `environment_taken`, if Host daemon knows its name. */
      linkedTo?: string | undefined;
      /**
       * `personal_access_token` when the session comes from a Personal access token (Desktop agent mode, SIGO-538): it cannot
       * manage tokens, so Settings hides that section. Absent for an interactive session. Never carries the token.
       */
      credential?: "personal_access_token" | undefined;
    };

/** Schema for Desktop account state exposed over IPC (validated as external input in the renderer). */
export const desktopAccountSchema: z.ZodType<DesktopAccountState> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unavailable") }),
  z.object({
    kind: z.literal("signed_out"),
    server: z.string(),
    official: z.boolean(),
    providers: z.array(accountProviderSchema),
    failed: desktopSignInFailureSchema.optional(),
    linked: z
      .object({
        server: z.string(),
        accountName: z.string().optional(),
      })
      .optional(),
  }),
  z.object({
    kind: z.literal("signing_in"),
    server: z.string(),
    official: z.boolean(),
    provider: accountProviderSchema.optional(),
  }),
  z.object({
    kind: z.literal("signed_in"),
    account: z.object({ name: z.string(), email: z.string(), id: z.string().optional() }),
    serviceOrigin: z.string().url().optional(),
    provider: accountProviderSchema.optional(),
    server: z.string(),
    official: z.boolean(),
    link: z.enum(["linked", "quota_reached", "environment_taken", "key_changed", "failed"]),
    quota: z.number().int().positive().optional(),
    linkedTo: z.string().optional(),
    credential: z.literal("personal_access_token").optional(),
  }),
]);

/** Desktop adds the Local owner computer marker to the account directory returned over IPC. */
export interface DesktopEnvironments extends AccountEnvironments {
  environments: (AccountEnvironments["environments"][number] & { self: boolean })[];
}

export const desktopEnvironmentsSchema: z.ZodType<DesktopEnvironments | undefined> =
  accountEnvironmentsSchema
    .extend({
      environments: z.array(
        accountEnvironmentsSchema.shape.environments.element.extend({ self: z.boolean() }),
      ),
    })
    .optional();

/**
 * Result of removing a computer from "My computers" over IPC: `link_changed` means the list is stale (refresh and retry),
 * `unlink_pending` means the Relay has not confirmed the disconnect (retry later).
 */
export const desktopRemoveEnvironmentResultSchema: z.ZodEnum<{
  removed: "removed";
  link_changed: "link_changed";
  unlink_pending: "unlink_pending";
  signed_out: "signed_out";
}> = z.enum(["removed", "link_changed", "unlink_pending", "signed_out"]);
export type DesktopRemoveEnvironmentResult = z.infer<typeof desktopRemoveEnvironmentResultSchema>;
/** Service outcome of removing a computer; `signed_out` only arises on the Desktop IPC hop. */
export type EnvironmentRemovalResult = Exclude<DesktopRemoveEnvironmentResult, "signed_out">;

/** Structured result returned over IPC when validating and switching the Desktop Account Service. */
export type DesktopServiceResult =
  | { ok: true; server: string; official: boolean; changed: boolean }
  | { ok: false; reason: "signed_in" }
  | { ok: false; reason: "no_official" }
  | { ok: false; reason: "invalid_address" }
  | { ok: false; reason: "unreachable" }
  | { ok: false; reason: "not_sigo" }
  | { ok: false; reason: "unsupported_version" }
  | { ok: false; reason: "origin_mismatch"; declared: string }
  | { ok: false; reason: "web_not_allowed"; web?: string | undefined }
  | { ok: false; reason: "no_providers" };

/** Schema for main-process `account-set-service` IPC results (validated as external input in the renderer). */
export const desktopServiceResultSchema: z.ZodType<DesktopServiceResult> = z.discriminatedUnion(
  "ok",
  [
    z.object({
      ok: z.literal(true),
      server: z.string(),
      official: z.boolean(),
      changed: z.boolean(),
    }),
    z.discriminatedUnion("reason", [
      z.object({ ok: z.literal(false), reason: z.literal("signed_in") }),
      z.object({ ok: z.literal(false), reason: z.literal("no_official") }),
      z.object({ ok: z.literal(false), reason: z.literal("invalid_address") }),
      z.object({ ok: z.literal(false), reason: z.literal("unreachable") }),
      z.object({ ok: z.literal(false), reason: z.literal("not_sigo") }),
      z.object({ ok: z.literal(false), reason: z.literal("unsupported_version") }),
      z.object({
        ok: z.literal(false),
        reason: z.literal("origin_mismatch"),
        declared: z.string(),
      }),
      z.object({
        ok: z.literal(false),
        reason: z.literal("web_not_allowed"),
        web: z.string().optional(),
      }),
      z.object({ ok: z.literal(false), reason: z.literal("no_providers") }),
    ]),
  ],
);

// ---- Personal access tokens (ADR-0050): format helpers plus the management API wire shapes. ----
export * from "./personal-access-token.ts";

/**
 * Management endpoints under better-auth (prefixed with ACCOUNT_AUTH_PATH): `create` (POST), `list` (GET), `revoke` (POST).
 * They accept only an interactive account session; a personal access token gets 403 there.
 */
export const PERSONAL_ACCESS_TOKEN_PATH = "/personal-access-token";

/**
 * Service that development agent mode (`pnpm dev:desktop --agent`) signs in to when SIGO_SERVICE_ORIGIN is unset.
 * Shared by the dev runner and Desktop main so both default to the same Service.
 */
export const AGENT_MODE_DEFAULT_SERVICE = "https://api.staging.sigo.sh";

/** Expiration choices in days; `null` means No expiry. Settings preselects the default. */
export const PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS = [7, 30, 90, 365] as const;
export const DEFAULT_PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS = 90;

/** 401 code for any unusable token (malformed, bad checksum, unknown, expired, issued by another service). */
export const INVALID_PERSONAL_ACCESS_TOKEN_CODE = "INVALID_PERSONAL_ACCESS_TOKEN";
/** 403 code for a valid token on a route outside its allowlist. */
export const PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE = "PERSONAL_ACCESS_TOKEN_FORBIDDEN";
/** Most unexpired tokens one account may hold; expired tokens stay listed but do not count. */
export const PERSONAL_ACCESS_TOKEN_LIMIT = 50;
/** 409 code from `create` when the account already holds `PERSONAL_ACCESS_TOKEN_LIMIT` unexpired tokens. */
export const PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE = "PERSONAL_ACCESS_TOKEN_LIMIT_REACHED";
/**
 * 429 code once an IP has sent too many unusable tokens; `/v1/*` routes answer `{ error: "rate_limited" }` instead.
 * Both carry `Retry-After`.
 */
export const PERSONAL_ACCESS_TOKEN_RATE_LIMITED_CODE = "PERSONAL_ACCESS_TOKEN_RATE_LIMITED";

export const createPersonalAccessTokenSchema: z.ZodObject<{
  name: z.ZodString;
  expiresInDays: z.ZodNullable<
    z.ZodLiteral<(typeof PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS)[number]>
  >;
}> = z.object({
  name: z.string().trim().min(1).max(64),
  expiresInDays: z.literal(PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS).nullable(),
});
export type CreatePersonalAccessToken = z.infer<typeof createPersonalAccessTokenSchema>;

/** Token metadata as listed; never includes the token or its hash. Timestamps are milliseconds; `expiresAt` null is No expiry. */
export const personalAccessTokenSummarySchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  displayPrefix: z.ZodString;
  expiresAt: z.ZodNullable<z.ZodNumber>;
  lastUsedAt: z.ZodNullable<z.ZodNumber>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string().min(1),
  name: z.string(),
  displayPrefix: z.string(),
  expiresAt: z.number().int().nullable(),
  lastUsedAt: z.number().int().nullable(),
  createdAt: z.number().int(),
});
export type PersonalAccessTokenSummary = z.infer<typeof personalAccessTokenSummarySchema>;

/** Response from `create`: the full `token` appears only here. */
export const createdPersonalAccessTokenSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  displayPrefix: z.ZodString;
  expiresAt: z.ZodNullable<z.ZodNumber>;
  createdAt: z.ZodNumber;
  token: z.ZodString;
}> = z.object({
  id: z.string().min(1),
  name: z.string(),
  displayPrefix: z.string(),
  expiresAt: z.number().int().nullable(),
  createdAt: z.number().int(),
  token: z.string().regex(PERSONAL_ACCESS_TOKEN_PATTERN),
});
export type CreatedPersonalAccessToken = z.infer<typeof createdPersonalAccessTokenSchema>;

export const personalAccessTokenListSchema: z.ZodObject<{
  tokens: z.ZodArray<typeof personalAccessTokenSummarySchema>;
}> = z.object({ tokens: z.array(personalAccessTokenSummarySchema) });

export const revokePersonalAccessTokenSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: z.string().min(1).max(128),
});

/**
 * `get-session` answered for a personal access token: the account session shape plus the token's own expiry, so clients can warn
 * before it lapses. The in-memory `session.expiresAt` equals the token expiry, or a rolling one-day horizon for No expiry.
 */
export const personalAccessTokenSessionSchema: z.ZodObject<{
  user: z.ZodObject<{ id: z.ZodString; name: z.ZodString; email: z.ZodString }>;
  session: z.ZodObject<{ expiresAt: z.ZodCoercedDate }>;
  personalAccessToken: z.ZodObject<{ id: z.ZodString; expiresAt: z.ZodNullable<z.ZodNumber> }>;
}> = z.object({
  user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
  session: z.object({ expiresAt: z.coerce.date() }),
  personalAccessToken: z.object({ id: z.string(), expiresAt: z.number().int().nullable() }),
});
export type PersonalAccessTokenSession = z.infer<typeof personalAccessTokenSessionSchema>;

export { officialWebOriginForService } from "./official-web-origin.ts";
