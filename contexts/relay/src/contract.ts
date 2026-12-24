import { z } from "zod";

import { channelKeyCertificateSchema } from "./channel-key-certificate.ts";
import { environmentOriginSchema, reportedEnvironmentOriginSchema } from "./environment-origin.ts";

export {
  CHANNEL_KEY_CERTIFICATE_LIFETIME_MS,
  CHANNEL_KEY_PROTOCOL_VERSION,
  channelKeyCertificateMessage,
  channelKeyCertificateSchema,
  verifyChannelKeyCertificate,
  type ChannelKeyCertificate,
} from "./channel-key-certificate.ts";

export {
  environmentLinkMessage,
  environmentOriginReportSchema,
  environmentOriginSchema,
  MAX_ORIGIN_LABEL,
  reportedEnvironmentOriginSchema,
  type EnvironmentOrigin,
  type EnvironmentOriginReport,
  type ReportedEnvironmentOrigin,
} from "./environment-origin.ts";

export const RELAY_PROTOCOL_V2 = "sigo-v2";
export const RELAY_PAIRED = "paired";
export const RELAY_DATA_RECEIPT = "receipt ";
export const RELAY_DATA_RECEIVED = "received";
export const RELAY_POOL = "pool ";
export const RELAY_DIAL = "dial ";
export const RELAY_V2_POOL_SIZE = 2;
export const RELAY_V2_DIAL_LIMIT = 4;
export const RELAY_V2_DIAL_TIMEOUT_MS = 5_000;
export const RELAY_V2_MAX_FRAME: number = 64 * 1024;
export const RELAY_V2_WINDOW_FRAMES = 16;
export const RELAY_V2_WINDOW_BYTES: number = 256 * 1024;
export const RELAY_V2_CLOSE = {
  environment_offline: 4404,
  environment_update_required: 4406,
  /** Sent to a Host daemon: another Environment took the place of this one on its computer (ADR-0100). */
  superseded: 4409,
  relay_dial_timeout: 4410,
  relay_overloaded: 4429,
} as const;
export const MAX_RELAY_CHANNELS = 64;
export const MAX_RELAY_REQUEST_BODY = 4096;
export { DEFAULT_MAX_STREAM_MESSAGE_BYTES, type StreamRoute } from "./stream-route.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isRelayId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

export function isEnvironmentKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{87}$/.test(value);
}

export function readRelayOrigin(value: string | null | undefined): URL | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")) &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    ) {
      return url;
    }
  } catch {
    return;
  }
}

/**
 * Service address entered by the user on the sign-in page: `https://` may be omitted and a trailing slash is allowed;
 * all other rules match readRelayOrigin (https only, or http://127.0.0.1 for local dev, with no path, query, fragment, or credentials). Returns an origin-only URL.
 */
export function readServiceAddress(input: string): URL | undefined {
  const value = input.trim();
  if (!value) return;
  return readRelayOrigin(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
}

export function relaySocketUrl(origin: URL, path: string): URL {
  const url = new URL(path, origin);
  url.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  return url;
}

export function relayV2EnvironmentPath(id: string) {
  return `/v2/environments/${id}`;
}

// ---- Host daemon connecting to EnvironmentRelay: the environment private key signs a one-time challenge issued by the Relay instead of using a shared connector secret. ----
// Upgrade request: `/v2/environments/<id>/host?key=<environment public key>`, with the Relay v2 subprotocol.
// Relay -> Host daemon: `challenge <nonce>`; Host daemon -> Relay: `proof <signature>`; Relay -> Host daemon: `ready`.
// Afterwards Host daemon reports round-trip time to the Relay on heartbeats: `latency <ms>`. Relay closes with 1008 on invalid signature.

export const RELAY_CHALLENGE = "challenge ";
export const RELAY_PROOF = "proof ";
export const RELAY_READY = "ready";
export const RELAY_STANDBY_CHALLENGE = "standby-challenge ";
export const RELAY_STANDBY_READY = "standby-ready";
export const RELAY_STANDBY_COMMIT = "standby-commit";
export const RELAY_LATENCY = "latency ";
/** Upper bound for reported latency; anything higher is treated as an invalid frame. */
export const MAX_RELAY_LATENCY_MS = 60_000;

/** Challenge signature payload: ECDSA P-256, SHA-256, P1363. Binds the environment and Relay-issued nonce so signatures cannot be reused across environments or replayed. */
export function hostDaemonChallengeMessage(
  environmentId: string,
  nonce: string,
  standby = false,
): string {
  const audience = standby ? "host-standby" : "host";
  return `Sigo relay v2 ${audience}\0${environmentId}\0${nonce}`;
}

// ---- Environment-signed HTTP requests: when Host daemon calls a service directly without going through the Relay (e.g. push gateway), it signs the request with the environment private key. ----
// `Authorization: Sigo-Environment <ms timestamp>.<signature>`; signature covers method, path (including environment id), timestamp, and body digest.
// The service verifies using the public key registered in EnvironmentLink and rejects timestamps outside the allowed window.

export const ENVIRONMENT_REQUEST_SCHEME = "Sigo-Environment";
/** Maximum allowed skew between signature timestamp and server time. */
export const ENVIRONMENT_REQUEST_MAX_SKEW_MS: number = 5 * 60_000;

/** Request signature payload: ECDSA P-256, SHA-256, P1363. `bodyDigest` is base64url of the request body SHA-256 (empty body included). */
export function environmentRequestMessage(request: {
  method: string;
  path: string;
  timestamp: number;
  bodyDigest: string;
}): string {
  return `Sigo environment request v1\0${request.method}\0${request.path}\0${request.timestamp}\0${request.bodyDigest}`;
}

/** Shape check for an account JWT (compact JWS); signature verification is performed by the Account Service using JWKS. */
export function isAccountToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 4096 &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)
  );
}

// ---- Environments under an account (EnvironmentLink): Host daemon registers using an account session; Web lists them by account. ----

export const ACCOUNT_ENVIRONMENTS_PATH = "/v1/account/environments";
export const MAX_ENVIRONMENT_NAME = 64;

/** Status supplied by Relay for each persisted EnvironmentLink. */
export interface EnvironmentStatus {
  online: boolean;
  latencyMs: number | null;
  lastSeenAt: number | null;
}

/** DELETE with a Bearer account session and a link ETag in If-Match releases the slot. */
export function accountEnvironmentPath(environmentId: string): string {
  return `${ACCOUNT_ENVIRONMENTS_PATH}/${environmentId}`;
}

export function readAccountEnvironmentPath(pathname: string): string | undefined {
  const prefix = ACCOUNT_ENVIRONMENTS_PATH + "/";
  if (!pathname.startsWith(prefix)) return;
  const id = pathname.slice(prefix.length);
  return isRelayId(id) ? id : undefined;
}

const CHANNEL_KEY_PATH_SUFFIX = "/channel-key";

/** PUT with a signed channel key certificate to rotate the current certificate of an active link. */
export function accountEnvironmentChannelKeyPath(environmentId: string): string {
  return accountEnvironmentPath(environmentId) + CHANNEL_KEY_PATH_SUFFIX;
}

export function readAccountEnvironmentChannelKeyPath(pathname: string): string | undefined {
  if (pathname.endsWith(CHANNEL_KEY_PATH_SUFFIX))
    return readAccountEnvironmentPath(pathname.slice(0, -CHANNEL_KEY_PATH_SUFFIX.length));
}

const ORIGIN_PATH_SUFFIX = "/origin";

/** PUT with an environment-signed `environmentOriginReportSchema` body to record the origin of an active link. */
export function accountEnvironmentOriginPath(environmentId: string): string {
  return accountEnvironmentPath(environmentId) + ORIGIN_PATH_SUFFIX;
}

export function readAccountEnvironmentOriginPath(pathname: string): string | undefined {
  if (pathname.endsWith(ORIGIN_PATH_SUFFIX))
    return readAccountEnvironmentPath(pathname.slice(0, -ORIGIN_PATH_SUFFIX.length));
}

/** The strong ETag `If-Match` carries for one persisted EnvironmentLink generation. */
export function environmentLinkETag(generation: string): string {
  return `"${generation}"`;
}

/** A strong ETag for one persisted instance of an EnvironmentLink. */
export function readEnvironmentLinkETag(etag: string | null): string | undefined {
  if (!etag || !etag.startsWith('"') || !etag.endsWith('"')) return;
  const generation = etag.slice(1, -1);
  if (environmentLinkGenerationSchema.safeParse(generation).success) return generation;
}

export const environmentLinkGenerationSchema: z.ZodString = z
  .string()
  .refine((value) => isRelayId(value) || /^legacy-\d+$/.test(value));

export const relayLinkSchema: z.ZodObject<{
  accountId: z.ZodString;
  publicKey: z.ZodString;
  generation: z.ZodString;
}> = z.object({
  accountId: z.string().min(1),
  publicKey: z.string().refine(isEnvironmentKey),
  generation: environmentLinkGenerationSchema,
});
export type RelayLink = z.infer<typeof relayLinkSchema>;

/** Request body for `POST ACCOUNT_ENVIRONMENTS_PATH` (Bearer account session). */
export const environmentLinkRequestSchema: z.ZodObject<{
  environmentId: z.ZodString;
  publicKey: z.ZodString;
  name: z.ZodString;
  proof: z.ZodString;
  origin: typeof reportedEnvironmentOriginSchema;
  channelKeyCertificate: z.ZodOptional<typeof channelKeyCertificateSchema>;
  replaces: z.ZodOptional<typeof environmentLinkGenerationSchema>;
}> = z.object({
  environmentId: z.string().regex(uuid),
  publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
  name: z.string().trim().min(1).max(MAX_ENVIRONMENT_NAME),
  // base64url of a 64-byte P1363 signature.
  proof: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  origin: reportedEnvironmentOriginSchema,
  channelKeyCertificate: channelKeyCertificateSchema.optional(),
  /**
   * Generation of the link of the same computer that the user agreed to replace, although it may be running.
   * Without it, only a link whose computer is offline is replaced.
   */
  replaces: environmentLinkGenerationSchema.optional(),
});
/** Request body for renaming an existing EnvironmentLink by its generation. */
export const environmentRenameSchema: z.ZodObject<{ name: z.ZodString }> = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(MAX_ENVIRONMENT_NAME)
    // oxlint-disable-next-line no-control-regex -- names are displayed in the terminal
    .regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u),
});

export type EnvironmentLinkRequest = z.infer<typeof environmentLinkRequestSchema>;

/** Registration succeeded: 200 `{ environmentId }`. */
export const environmentLinkedSchema: z.ZodObject<{ environmentId: z.ZodString }> = z.object({
  environmentId: z.string(),
});

/** The link that already has the place of the computer that wants to link. */
export const activeComputerSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  generation: typeof environmentLinkGenerationSchema;
}> = z.object({
  id: z.string(),
  name: z.string(),
  generation: environmentLinkGenerationSchema,
});
export type ActiveComputer = z.infer<typeof activeComputerSchema>;

/** Why an Environment ID is unavailable: another Account owns it, or this Account holds it under an older identity key. */
export const environmentTakenReasonSchema: z.ZodEnum<{
  other_account: "other_account";
  key_changed: "key_changed";
}> = z.enum(["other_account", "key_changed"]);
export type EnvironmentTakenReason = z.infer<typeof environmentTakenReasonSchema>;

/**
 * Stable error codes for failed registration: `session_required` (401), `invalid_request` / `invalid_proof` (400),
 * `quota_reached` (403, includes the account's environment quota), `environment_taken` (409, with `reason`: the environment
 * belongs to another account, or this account's record holds an older key; older Services omit `reason`),
 * `computer_active` (409, with `computer`: another Environment on the same computer has its place and is running, or
 * `replaces` named a link that no longer has it; ask, then send the request again with `replaces: computer.generation`),
 * `rate_limited` (429, too many requests from the same IP; also applies to GET list).
 */
export const environmentLinkErrorSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ error: z.ZodLiteral<"quota_reached">; quota: z.ZodNumber }>,
    z.ZodObject<{
      error: z.ZodLiteral<"computer_active">;
      computer: typeof activeComputerSchema;
    }>,
    z.ZodObject<{
      error: z.ZodLiteral<"environment_taken">;
      reason: z.ZodOptional<typeof environmentTakenReasonSchema>;
    }>,
    z.ZodObject<{
      error: z.ZodEnum<{
        session_required: "session_required";
        credential_forbidden: "credential_forbidden";
        invalid_request: "invalid_request";
        invalid_proof: "invalid_proof";
        rate_limited: "rate_limited";
        link_changed: "link_changed";
        link_precondition_required: "link_precondition_required";
        unlink_pending: "unlink_pending";
        link_pending: "link_pending";
      }>;
    }>,
  ],
  "error"
> = z.discriminatedUnion("error", [
  z.object({ error: z.literal("quota_reached"), quota: z.number().int().nonnegative() }),
  z.object({ error: z.literal("computer_active"), computer: activeComputerSchema }),
  z.object({
    error: z.literal("environment_taken"),
    reason: environmentTakenReasonSchema.optional(),
  }),
  z.object({
    error: z.enum([
      "session_required",
      "credential_forbidden",
      "invalid_request",
      "invalid_proof",
      "rate_limited",
      "link_changed",
      "link_precondition_required",
      "unlink_pending",
      "link_pending",
    ]),
  }),
]);
export type EnvironmentLinkError = z.infer<typeof environmentLinkErrorSchema>;

/**
 * `GET ACCOUNT_ENVIRONMENTS_PATH`: the account's environment quota and linked environments (ordered by link time).
 * `online` indicates Host daemon is currently connected to the Relay; `latencyMs` is Host daemon-to-Relay round-trip time (null when offline);
 * `lastSeenAt` is the most recent time seen online on the Relay (null if never connected).
 * `publicKey` is the registered environment public key: devices use it to verify the environment signature in the end-to-end handshake (implicitly trusting the linked Service).
 * `channelKeyCertificate` is the latest published static channel key certificate, when available.
 * `generation` identifies the persisted link instance; `DELETE` sends it as `If-Match` to remove that computer (absent from older Services).
 * `origin` is what the environment is on its computer (ADR-0100); absent until a link from before origins reports one.
 * `duplicateOf` marks a second link of the same computer: the id of the environment that has its place.
 * Linking either one again with `replaces` set to the generation of the other keeps only that one.
 */
export const accountEnvironmentsSchema: z.ZodObject<{
  quota: z.ZodNumber;
  environments: z.ZodArray<
    z.ZodObject<{
      id: z.ZodString;
      name: z.ZodString;
      publicKey: z.ZodString;
      linkedAt: z.ZodCoercedDate;
      online: z.ZodBoolean;
      latencyMs: z.ZodNullable<z.ZodNumber>;
      lastSeenAt: z.ZodNullable<z.ZodCoercedDate>;
      generation: z.ZodOptional<typeof environmentLinkGenerationSchema>;
      origin: z.ZodOptional<typeof environmentOriginSchema>;
      duplicateOf: z.ZodOptional<z.ZodString>;
      channelKeyCertificate: z.ZodCatch<z.ZodOptional<typeof channelKeyCertificateSchema>>;
    }>
  >;
}> = z.object({
  quota: z.number().int().nonnegative(),
  environments: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
      linkedAt: z.coerce.date(),
      online: z.boolean(),
      latencyMs: z.number().int().nonnegative().nullable(),
      lastSeenAt: z.coerce.date().nullable(),
      generation: environmentLinkGenerationSchema.optional(),
      origin: environmentOriginSchema.optional(),
      duplicateOf: z.string().optional(),
      channelKeyCertificate: channelKeyCertificateSchema.optional().catch(undefined),
    }),
  ),
});
export type AccountEnvironments = z.infer<typeof accountEnvironmentsSchema>;

/**
 * Local environment status check to see if it is still linked to its account (`sigo status`, Host daemon startup).
 * Returns `linked: false` after account deletion or unlinking, and the environment reports that the account link was removed.
 * Only answers whether the caller-known environment and account remain paired without revealing ownership; unauthenticated, since an unlinked environment can no longer prove identity.
 */
export const ENVIRONMENT_LINK_STATUS_PATH = "/v1/environment-link";

export const environmentLinkStatusRequestSchema: z.ZodObject<{
  environmentId: z.ZodString;
  accountId: z.ZodString;
  includeActive: z.ZodOptional<z.ZodBoolean>;
  publicKey: z.ZodOptional<z.ZodString>;
}> = z.object({
  environmentId: z.string().regex(uuid),
  accountId: z.string().min(1).max(128),
  includeActive: z.boolean().optional(),
  publicKey: z
    .string()
    .regex(/^[A-Za-z0-9_-]{87}$/)
    .optional(),
});
export type EnvironmentLinkStatusRequest = z.infer<typeof environmentLinkStatusRequestSchema>;

/**
 * 200 `{ linked }`; `superseded` is true when the link is gone because another Environment took the place of this one on
 * its computer (ADR-0100). Returns 400 `{ error: "invalid_request" }` on invalid request body.
 */
export const environmentLinkStatusSchema: z.ZodObject<{
  linked: z.ZodBoolean;
  active: z.ZodOptional<z.ZodBoolean>;
  keyMatches: z.ZodOptional<z.ZodBoolean>;
  superseded: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  linked: z.boolean(),
  active: z.boolean().optional(),
  keyMatches: z.boolean().optional(),
  superseded: z.boolean().optional(),
});
export type EnvironmentLinkStatus = z.infer<typeof environmentLinkStatusSchema>;

// ---- BootstrapGrant: a one-time credential issued by the Service for an account session, bound to a device public key and valid for a single environment (ADR-0002). ----
// A device POSTs `bootstrapGrantPath(environmentId)` (Bearer account session, body `{ key: device public key JWK }`).
// Issued only when the session account owns the EnvironmentLink; otherwise 404 `unknown_environment` (without leaking environment ownership).
// The grant is a JWT signed by the Service signing key (published via JWKS): header `typ` is BOOTSTRAP_GRANT_TYPE; `iss` is Service origin,
// `sub` is account id, `aud` is environment id, `cnf.jkt` is the RFC 7638 thumbprint of the device public key, `jti` is random, and `exp - iat` is 60 seconds.
// The device sends the grant along with proof of key possession to the environment over the Secure channel after acknowledging the authenticated Host reply; Access verifies and redeems it once.

export const BOOTSTRAP_GRANT_TYPE = "sigo-grant+jwt";
export const BOOTSTRAP_GRANT_LIFETIME_SECONDS = 60;

export function bootstrapGrantPath(environmentId: string): string {
  return `${accountEnvironmentPath(environmentId)}/grant`;
}

/** Extracts the environment id from `bootstrapGrantPath`; returns undefined if the path does not match. */
export function readBootstrapGrantPath(pathname: string): string | undefined {
  const prefix = ACCOUNT_ENVIRONMENTS_PATH + "/";
  if (!pathname.startsWith(prefix) || !pathname.endsWith("/grant")) return;
  const id = pathname.slice(prefix.length, -"/grant".length);
  return isRelayId(id) ? id : undefined;
}

const coordinate = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** Device public key: ECDSA P-256 public key JWK (matching the `key` shape in Access device proofs). */
export const deviceKeySchema: z.ZodObject<{
  kty: z.ZodLiteral<"EC">;
  crv: z.ZodLiteral<"P-256">;
  x: z.ZodString;
  y: z.ZodString;
}> = z.object({ kty: z.literal("EC"), crv: z.literal("P-256"), x: coordinate, y: coordinate });
export type DeviceKey = z.infer<typeof deviceKeySchema>;

/** Hash input for RFC 7638 thumbprint (required members in lexicographical order, no whitespace); SHA-256 then base64url yields `cnf.jkt`. */
export function deviceKeyThumbprintInput(key: DeviceKey): string {
  return `{"crv":"${key.crv}","kty":"${key.kty}","x":"${key.x}","y":"${key.y}"}`;
}

export const bootstrapGrantRequestSchema: z.ZodObject<{
  key: typeof deviceKeySchema;
}> = z.object({ key: deviceKeySchema });
export type BootstrapGrantRequest = z.infer<typeof bootstrapGrantRequestSchema>;

/** 200 `{ grant }`. */
export const bootstrapGrantResponseSchema: z.ZodObject<{ grant: z.ZodString }> = z.object({
  grant: z.string().max(4096),
});

/**
 * Failure codes: `session_required` (401), `invalid_request` (400), `unknown_environment` (404),
 * `rate_limited` (429, too many grant requests from the same IP).
 */
export type BootstrapGrantError = {
  error:
    | "session_required"
    | "credential_forbidden"
    | "invalid_request"
    | "unknown_environment"
    | "rate_limited";
};

/** Grant claims; `aud` can only be a single environment id. */
export const bootstrapGrantClaimsSchema: z.ZodObject<{
  iss: z.ZodString;
  sub: z.ZodString;
  aud: z.ZodString;
  jti: z.ZodString;
  iat: z.ZodNumber;
  exp: z.ZodNumber;
  cnf: z.ZodObject<{ jkt: z.ZodString }>;
  link_generation: z.ZodOptional<typeof environmentLinkGenerationSchema>;
}> = z.object({
  iss: z.string(),
  sub: z.string().min(1).max(128),
  aud: z.string().regex(uuid),
  jti: z.string().min(16).max(128),
  iat: z.number().int(),
  exp: z.number().int(),
  cnf: z.object({ jkt: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
  link_generation: environmentLinkGenerationSchema.optional(),
});
export type BootstrapGrantClaims = z.infer<typeof bootstrapGrantClaimsSchema>;

export {
  topicCursorSchema,
  topicRequestSchema,
  type TopicCursor,
  type TopicPublication,
  type TopicState,
} from "./topic.ts";
export { MOBILE_CHANNEL_IDLE_MS, channelAccessReplySchema } from "./channel-protocol.ts";
export {
  LOCAL_CHANNEL_FRAME_BYTES,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
} from "./channel-protocol.ts";
export { applyTopicPatch, diffTopicValue } from "./topic-patch.ts";
