import { accountEnvironmentsSchema, type AccountEnvironments } from "@sigo/relay/contract";
import { z } from "zod";

import { accountProviderSchema, type AccountProvider } from "./service-metadata.ts";

/** Existing native connector OAuth navigation scheme. */
export const DESKTOP_PROTOCOL = "sh.sigo.desktop";
/** Latest Sigo Desktop installer download page. */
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
/** Retired Desktop browser entry. */
export const DESKTOP_SIGN_IN_PATH = "/v1/desktop/sign-in";
/** Query markers identifying a retired Desktop browser entry on Web. */
export const DESKTOP_SIGN_IN_STATE_PARAM = "desktop_state";
export const DESKTOP_SIGN_IN_CHALLENGE_PARAM = "code_challenge";
/** Maximum length for Desktop display Computer name (matches Environment identity `COMPUTER_NAME_MAX_LENGTH`). */
export const DESKTOP_COMPUTER_NAME_MAX_LENGTH = 64;
/** Retired Desktop browser handoff. */
export const DESKTOP_HANDOFF_PATH = "/v1/desktop/handoff";
/** Web landing route after Desktop sign-in completes in the system browser (decision 0104). */
export const DESKTOP_CONNECTED_PATH = "/desktop/connected";
/** CLI uses the same browser OAuth and PKCE exchange with an IPv4 loopback callback (RFC 8252). */
export const CLI_SIGN_IN_PATH = "/v1/cli/sign-in";
export const CLI_HANDOFF_PATH = "/v1/cli/handoff";
/** Display-only Computer name: trimmed, 1..64 chars, single line with no control characters. */
export const desktopComputerNameSchema: z.ZodString = z
  .string()
  .trim()
  .min(1)
  .max(DESKTOP_COMPUTER_NAME_MAX_LENGTH)
  // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point of this check
  .regex(/^[^\u0000-\u001f\u007f]+$/);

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
 * Result of removing a computer from "My computers" over IPC: `link_changed` means the computer is online again or linked again (refresh),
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
