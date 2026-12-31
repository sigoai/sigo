import { z } from "zod";

import { accountProviderSchema, type AccountProvider } from "./service-metadata.ts";

/** Web starts sign-in via top-level navigation so cross-origin fetch does not lose the OAuth state cookie. */
export const WEB_SIGN_IN_PATH = "/v1/web/sign-in";
/** After sign-in completes, the service returns a one-time handoff token in the Web URL fragment (`#handoff=`). */
export const WEB_HANDOFF_PATH = "/v1/web/handoff";
/** Query parameter at Web sign-in start: page origin to return to after sign-in (used by local workbench pages; defaults to SIGO_WEB_ORIGIN). */
export const WEB_SIGN_IN_ORIGIN_PARAM = "origin";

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

/**
 * The provider's email belongs to an account that does not have this provider yet (ADR-0130). The code travels as
 * `error` in a redirect and as `code` in a JSON answer, with the fields of `SignInConflict` beside it.
 */
export const ACCOUNT_EXISTS_CODE = "account_exists";

const signInMethodSchema: z.ZodEnum<{
  github: "github";
  google: "google";
  apple: "apple";
  lark: "lark";
}> = z.enum(["github", "google", "apple", "lark"]);

export interface SignInConflict {
  /** The provider that was refused. */
  provider: AccountProvider;
  /** How that account signs in. Empty when the provider did not prove that the person owns the email. */
  methods: z.infer<typeof signInMethodSchema>[];
}

export const signInConflictSchema: z.ZodType<SignInConflict> = z.object({
  provider: accountProviderSchema,
  methods: z.array(signInMethodSchema),
});

/** Conflict in the JSON answer of a native sign-in, or undefined for any other answer. */
export function parseSignInConflict(body: unknown): SignInConflict | undefined {
  const parsed = z
    .object({ code: z.literal(ACCOUNT_EXISTS_CODE) })
    .and(signInConflictSchema)
    .safeParse(body);
  return parsed.success
    ? { provider: parsed.data.provider, methods: parsed.data.methods }
    : undefined;
}

export function writeSignInConflict(params: URLSearchParams, conflict: SignInConflict): void {
  params.set("error", ACCOUNT_EXISTS_CODE);
  params.set("provider", conflict.provider);
  params.set("methods", conflict.methods.join(","));
}

/** Conflict in the parameters of a redirect. Anyone can write such a URL, so only known names pass. */
export function readSignInConflict(params: URLSearchParams): SignInConflict | undefined {
  return parseSignInConflict({
    code: params.get("error"),
    provider: params.get("provider"),
    methods: params.get("methods")?.split(",").filter(Boolean) ?? [],
  });
}

const METHOD_NAMES = { github: "GitHub", google: "Google", apple: "Apple", lark: "Lark" } as const;

/** What to do now, in the same words on every page that offers the ways to sign in. */
export function describeSignInConflict({ methods }: SignInConflict): string {
  const names = methods.map((method) => METHOD_NAMES[method]).join(" or ");
  return names
    ? `This email already has a Sigo account. Continue with ${names} to use it.`
    : "This email already has a Sigo account. Sign in the way you did before.";
}

/** Sign-in result carried in the URL fragment when Web returns to the home page. */
export type WebHandoff =
  | { kind: "token"; token: string }
  | { kind: "error"; conflict?: SignInConflict };

export function readWebHandoff(hash: string): WebHandoff | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("handoff");
  if (token && /^[A-Za-z0-9_-]{16,128}$/.test(token)) return { kind: "token", token };
  const conflict = readSignInConflict(params);
  if (conflict) return { kind: "error", conflict };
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

/** Account identity returned by the non-consuming Add phone preview. */
export const addDeviceLoginAccountSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
}> = z.object({ id: z.string().min(1), name: z.string() });
export type AddDeviceLoginAccount = z.infer<typeof addDeviceLoginAccountSchema>;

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
