import { accountEnvironmentsSchema, type AccountEnvironments } from "@sigo/relay/contract";
import { z } from "zod";

import { accountProviderSchema, type AccountProvider } from "./service-metadata.ts";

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
/** Native client Relay origin scheme: `sigo-local://workbench` is a fixed Origin string that no web page can produce, presented by Rust Relay initiators (Desktop, Host daemon peers). */
export const DESKTOP_WORKBENCH_SCHEME = "sigo-local";
export const DESKTOP_WORKBENCH_HOST = "workbench";
/**
 * WebSocket Origin when the desktop workbench renderer opens another environment under the account through Relay (SIGO-167, symmetric with `sigo://` on mobile):
 * webpages cannot produce this origin. Relay accepts only this exact canonical string rather than matching by scheme prefix.
 */
export const DESKTOP_WORKBENCH_ORIGIN: string = `${DESKTOP_WORKBENCH_SCHEME}://${DESKTOP_WORKBENCH_HOST}`;
/**
 * Native Desktop Web surface scheme and origin (ADR-0087 §5): bundled `apps/web` served by a custom `WKURLSchemeHandler`
 * at `sigo-app://web/`. Admitted by Service CORS, Sync/Collab WebSockets, and auth trustedOrigins, but NOT by Relay.
 */
export const DESKTOP_WEB_SURFACE_SCHEME = "sigo-app";
export const DESKTOP_WEB_SURFACE_HOST = "web";
export const DESKTOP_WEB_SURFACE_ORIGIN: string = `${DESKTOP_WEB_SURFACE_SCHEME}://${DESKTOP_WEB_SURFACE_HOST}`;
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
