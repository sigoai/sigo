import {
  inboxRequestSchema,
  inboxResolutionSchema,
  terminalReferenceSchema,
  type InboxRequest,
} from "@sigo/terminals/contract";
import { z } from "zod";

/** Platform of the push registration: iOS carries placeholder copy rewritten by Notification Service Extension; Android uses data messages. */
export const PUSH_PLATFORMS = ["ios", "android"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export const pushRegistrationSchema: z.ZodObject<{
  registration: z.ZodUUID;
  encryptionKey: z.ZodString;
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
  doneOnlyWhenAway: z.ZodDefault<z.ZodBoolean>;
}> = z.object({
  registration: z.uuid(),
  encryptionKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
  token: z
    .string()
    .max(256)
    .regex(/^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/),
  platform: z.enum(PUSH_PLATFORMS),
  /**
   * Settings "Done - Only notify when away": when enabled, skip Done pushes while the computer is in use (desktop reports active).
   * Older app registrations lack this field and default to enabled.
   */
  doneOnlyWhenAway: z.boolean().default(true),
});
export type PushRegistration = z.infer<typeof pushRegistrationSchema>;
/** Registration input shape: `doneOnlyWhenAway` may be omitted (older app versions). */
export type PushRegistrationInput = z.input<typeof pushRegistrationSchema>;

/**
 * Maximum length of sealed payload (base64). APNs and Expo cap total push size at 4 KB; with `aps` and registration ID included,
 * 3 KB is reserved for the ciphertext itself, and the sender trims trailing lines if exceeded.
 */
export const MAX_SEALED_PUSH_LENGTH = 3072;

export const pushEnvelopeSchema: z.ZodObject<{
  registration: z.ZodUUID;
  sealed: z.ZodBase64;
}> = z.object({
  registration: z.uuid(),
  sealed: z.base64().min(40).max(MAX_SEALED_PUSH_LENGTH),
});

export function pushAssociatedData(registration: string) {
  return `Sigo push v1\n${registration}`;
}

export const pushTargetSchema: z.ZodObject<{
  deliveryId: z.ZodUUID;
}> = z.object({ deliveryId: z.uuid() });

/** Three pushable agent states, each with its own alert tier: Needs you, Error, and Done. */
export const PUSH_ALERT_STATES = ["blocked", "error", "done"] as const;
export type PushAlertState = (typeof PUSH_ALERT_STATES)[number];

/**
 * Visible placeholder copy for encrypted pushes (no terminal content; decrypted on device).
 * Temporarily accepts both the new English placeholder and legacy Chinese placeholder so
 * Relay Workers and Host daemons remain interoperable across rolling upgrades (ADR-0029).
 */
export const PUSH_PLACEHOLDER_BODIES = [
  "New notification. Open Sigo to view.",
  "有新提醒，打开应用查看。",
] as const;
export const PUSH_PLACEHOLDER: {
  readonly title: "Sigo";
  readonly body: "New notification. Open Sigo to view.";
} = { title: "Sigo", body: PUSH_PLACEHOLDER_BODIES[0] };
/** Fallback copy shown when the device cannot decrypt the sealed push payload. */
export const PUSH_UNREADABLE = {
  title: "Sigo",
  body: "Unable to decrypt this notification. Open Sigo to re-enable notifications.",
} as const;

/** States allowed in sealed content: in addition to the three alert tiers, `handled` replaces the original notification after handling elsewhere. */
export const PUSH_CONTENT_STATES = ["blocked", "error", "done", "handled"] as const;
export type PushContentState = (typeof PUSH_CONTENT_STATES)[number];

/**
 * iOS notification category: Needs you alerts include action buttons (1, 2, Return), text reply, mark read, and snooze.
 * Attached via `categoryId` in the push on iOS, attached upon decryption before display on Android, and stripped by NSE when replacing with "Handled elsewhere".
 */
export const PUSH_REQUEST_CATEGORY = "sigo.request";

/** Four Bot push categories (Decision 0053): guardrail (time-sensitive), delivery (awaiting review), error, and question. */
export const BOT_PUSH_CATEGORIES = ["guardrail", "delivery", "error", "question"] as const;
export type BotPushCategory = (typeof BOT_PUSH_CATEGORIES)[number];

/**
 * Lock-screen quick-reply category restricted solely to Bot `question` cards (Decision 0053).
 * Guardrail, delivery, and error notifications must never carry lock-screen approval or quick-reply actions.
 */
export const PUSH_BOT_QUESTION_CATEGORY = "sigo.bot.question";

export interface BotPushOption {
  key: string;
  label: string;
}

export const botPushOptionSchema: z.ZodType<BotPushOption> = z.object({
  key: z.string().min(1).max(32),
  label: z.string().min(1).max(120),
});

export interface BotPushTarget {
  environmentId: string;
  botId: string;
  botName: string;
  cardId: string;
  cardVersion: number;
  taskId?: string | undefined;
  taskNumber?: number | undefined;
  category: BotPushCategory;
  /** Quick-reply options populated ONLY for `question` cards. */
  options?: BotPushOption[] | undefined;
}

export const botPushTargetSchema: z.ZodType<BotPushTarget> = z.object({
  environmentId: z.string().min(1),
  botId: z.string().min(1),
  botName: z.string().min(1),
  cardId: z.string().min(1),
  cardVersion: z.number().int().min(0),
  taskId: z.string().min(1).optional(),
  taskNumber: z.number().int().min(1).optional(),
  category: z.enum(BOT_PUSH_CATEGORIES),
  options: z.array(botPushOptionSchema).max(3).optional(),
});

/**
 * Plaintext sealed inside a push: delivery ID, state, title, question text, and trailing lines. `thread` is an opaque terminal or Bot identifier
 * used to group notifications. `request` is present only for terminal Needs you (and its replacement `handled`) to support lock-screen quick reply;
 * `bot` is present for Bot DecisionCard alerts (guardrail, delivery, error, question);
 * `collapse` is an opaque replacement key for the same request/card: used as `collapseId` on iOS and notification tag on Android to replace the original notification once handled elsewhere.
 */
export interface PushContent {
  deliveryId: string;
  state: PushContentState;
  title: string;
  message: string | null;
  tail: string[];
  thread: string;
  request: InboxRequest | null;
  collapse: string | null;
  bot?: BotPushTarget | null | undefined;
}

export const pushContentSchema: z.ZodType<PushContent> = z.object({
  deliveryId: z.uuid(),
  state: z.enum(PUSH_CONTENT_STATES),
  title: z.string(),
  message: z.string().nullable(),
  tail: z.array(z.string()),
  thread: z.string(),
  // Pushes prior to SIGO-80 omit these two fields.
  request: inboxRequestSchema.nullable().default(null),
  collapse: z.string().max(64).nullable().default(null),
  // Pushes prior to SIGO-378 omit `bot`.
  bot: botPushTargetSchema.nullable().default(null),
});

const STATE_LABELS: Record<PushContentState, string> = {
  blocked: "Needs you",
  error: "Error",
  done: "Done",
  handled: "Handled elsewhere",
};

const BOT_CATEGORY_LABELS: Record<BotPushCategory, string> = {
  guardrail: "Guardrail awaiting approval",
  delivery: "Delivery awaiting review",
  error: "Task failed",
  question: "Question",
};

/** Decrypted alert title and body; the Swift implementation in the iOS extension matches this exact format. */
export function pushAlertText(content: PushContent): { title: string; body: string } {
  if (content.state === "handled") return { title: content.title, body: STATE_LABELS.handled };
  const fallback = content.bot
    ? BOT_CATEGORY_LABELS[content.bot.category]
    : STATE_LABELS[content.state];
  return {
    title: content.title,
    body: [content.message?.trim() || fallback, ...content.tail].join("\n"),
  };
}

/**
 * Host daemon Inbox and push registration endpoints. Inbox endpoints serve both callers (trusted devices with proof, local owner without);
 * push registration belongs exclusively to trusted devices.
 */
export const INBOX_PATHS: {
  readonly inbox: "/api/inbox";
  readonly stream: "/api/inbox/stream";
  readonly mark: "/api/inbox/mark";
  readonly preview: "/api/inbox/preview";
  readonly reply: "/api/inbox/reply";
  readonly open: "/api/inbox/open";
  readonly pushRegister: "/api/push/register";
} = {
  inbox: "/api/inbox",
  stream: "/api/inbox/stream",
  mark: "/api/inbox/mark",
  preview: "/api/inbox/preview",
  reply: "/api/inbox/reply",
  open: "/api/inbox/open",
  pushRegister: "/api/push/register",
};

export const inboxTargetSchema: z.ZodUnion<
  readonly [
    z.ZodObject<{
      deliveryId: z.ZodUUID;
    }>,
    z.ZodObject<{
      request: z.ZodObject<{
        reference: z.ZodObject<{
          environmentId: z.ZodString;
          coreId: z.ZodString;
          address: z.ZodString;
        }>;
        createdAt: z.ZodNumber;
        turn: z.ZodNumber;
        blockedAt: z.ZodNumber;
      }>;
    }>,
    z.ZodObject<{
      terminal: z.ZodObject<{
        environmentId: z.ZodString;
        coreId: z.ZodString;
        address: z.ZodString;
      }>;
    }>,
  ]
> = z.union([
  pushTargetSchema,
  z.object({ request: inboxRequestSchema }),
  z.object({ terminal: terminalReferenceSchema }),
]);
export type InboxTarget = z.infer<typeof inboxTargetSchema>;

export const deliverySchema: z.ZodObject<{
  state: z.ZodEnum<{
    unknown: "unknown";
    pending: "pending";
    submitted: "submitted";
    provider_accepted: "provider_accepted";
    failed: "failed";
    suppressed: "suppressed";
  }>;
  readAt: z.ZodNullable<z.ZodNumber>;
  handledAt: z.ZodNullable<z.ZodNumber>;
}> = z.object({
  // suppressed: a device was viewing this terminal in the foreground, or the computer was active when the device only wanted Done-when-away; no push sent, recorded only for deduplication.
  state: z.enum(["pending", "submitted", "provider_accepted", "failed", "unknown", "suppressed"]),
  readAt: z.number().int().nullable(),
  handledAt: z.number().int().nullable(),
});
export const inboxOpenResponseSchema: z.ZodIntersection<
  z.ZodDiscriminatedUnion<
    [
      z.ZodObject<{
        status: z.ZodLiteral<"current">;
        reference: z.ZodObject<{
          environmentId: z.ZodString;
          coreId: z.ZodString;
          address: z.ZodString;
        }>;
      }>,
      z.ZodObject<{
        status: z.ZodEnum<{
          core_unavailable: "core_unavailable";
          handled: "handled";
          superseded: "superseded";
          terminal_unavailable: "terminal_unavailable";
          unverifiable: "unverifiable";
        }>;
      }>,
    ],
    "status"
  >,
  z.ZodObject<{
    delivery: z.ZodOptional<
      z.ZodObject<{
        state: z.ZodEnum<{
          unknown: "unknown";
          pending: "pending";
          submitted: "submitted";
          provider_accepted: "provider_accepted";
          failed: "failed";
          suppressed: "suppressed";
        }>;
        readAt: z.ZodNullable<z.ZodNumber>;
        handledAt: z.ZodNullable<z.ZodNumber>;
      }>
    >;
  }>
> = inboxResolutionSchema.and(z.object({ delivery: deliverySchema.optional() }));

// ---- Push gateway (service notifications): Host daemon hands sealed deliveries to the gateway, which swaps in the token and forwards to Expo Push. ----
// All paths live under `/v1/push/environments/<environmentId>/` and are signed by the environment's private key (relay's `environmentRequestMessage`).
// The gateway stores only push tokens and forwarding records; deduplication, read state, and resolution remain on the environment.

export const PUSH_GATEWAY_PREFIX = "/v1/push/environments/";

export type PushGatewayRoute =
  | { environmentId: string; action: "registration"; device: string }
  | { environmentId: string; action: "send" | "receipts" | "live-activity" };

const GATEWAY_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** `PUT` / `DELETE` a device registration, `POST` send / receipts, `PUT` / `DELETE` Live Activity reports. */
export function pushGatewayPath(
  environmentId: string,
  ...rest: ["registrations", string] | ["send"] | ["receipts"] | ["live-activity"]
): string {
  return PUSH_GATEWAY_PREFIX + [environmentId, ...rest].map(encodeURIComponent).join("/");
}

export function readPushGatewayPath(pathname: string): PushGatewayRoute | undefined {
  if (!pathname.startsWith(PUSH_GATEWAY_PREFIX)) return;
  const [environmentId, action, device, extra] = pathname
    .slice(PUSH_GATEWAY_PREFIX.length)
    .split("/");
  if (!environmentId || !GATEWAY_ID.test(environmentId) || extra !== undefined) return;
  if (action === "registrations" && device && GATEWAY_ID.test(device))
    return { environmentId, action: "registration", device };
  if (
    (action === "send" || action === "receipts" || action === "live-activity") &&
    device === undefined
  )
    return { environmentId, action };
}

/** `PUT registrations/<device>`: carries only token and platform; encryption keys stay on the environment. */
export const pushGatewayRegistrationSchema: z.ZodObject<{
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
}> = pushRegistrationSchema.pick({ token: true, platform: true }).strict();
export type PushGatewayRegistration = z.infer<typeof pushGatewayRegistrationSchema>;

/**
 * Expo Push message sent to the gateway (without `to`): accepts only environment-sealed alerts with placeholder visible copy,
 * preventing the gateway from being abused to forward plaintext.
 */
export const sealedPushMessageSchema: z.ZodObject<{
  ttl: z.ZodNumber;
  priority: z.ZodEnum<{ high: "high"; normal: "normal" }>;
  data: typeof pushEnvelopeSchema;
  title: z.ZodOptional<z.ZodLiteral<"Sigo">>;
  body: z.ZodOptional<
    z.ZodEnum<{
      "New notification. Open Sigo to view.": "New notification. Open Sigo to view.";
      "有新提醒，打开应用查看。": "有新提醒，打开应用查看。";
    }>
  >;
  mutableContent: z.ZodOptional<z.ZodLiteral<true>>;
  interruptionLevel: z.ZodOptional<
    z.ZodEnum<{ "time-sensitive": "time-sensitive"; active: "active"; passive: "passive" }>
  >;
  badge: z.ZodOptional<z.ZodNumber>;
  categoryId: z.ZodOptional<
    z.ZodEnum<{ "sigo.request": "sigo.request"; "sigo.bot.question": "sigo.bot.question" }>
  >;
  collapseId: z.ZodOptional<z.ZodString>;
}> = z
  .object({
    ttl: z
      .number()
      .int()
      .min(0)
      .max(28 * 24 * 60 * 60),
    priority: z.enum(["high", "normal"]),
    data: pushEnvelopeSchema,
    title: z.literal(PUSH_PLACEHOLDER.title).optional(),
    body: z.enum(PUSH_PLACEHOLDER_BODIES).optional(),
    mutableContent: z.literal(true).optional(),
    interruptionLevel: z.enum(["time-sensitive", "active", "passive"]).optional(),
    badge: z.number().int().min(0).max(9999).optional(),
    categoryId: z.enum([PUSH_REQUEST_CATEGORY, PUSH_BOT_QUESTION_CATEGORY]).optional(),
    collapseId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
  })
  .strict();
export type SealedPushMessage = z.infer<typeof sealedPushMessageSchema>;

/** `POST send`: `id` identifies this forward (primary key of the forward record; replays are rejected), and `device` points to the gateway registration. */
export const pushGatewaySendSchema: z.ZodObject<{
  id: z.ZodUUID;
  device: z.ZodString;
  message: typeof sealedPushMessageSchema;
}> = z
  .object({ id: z.uuid(), device: z.string().regex(GATEWAY_ID), message: sealedPushMessageSchema })
  .strict();
export type PushGatewaySend = z.infer<typeof pushGatewaySendSchema>;

/** `POST receipts`: query only tickets forwarded by this environment through the gateway. */
export const pushGatewayReceiptsSchema: z.ZodObject<{
  ids: z.ZodArray<z.ZodString>;
}> = z.object({ ids: z.array(z.string().min(1).max(128)).min(1).max(1000) }).strict();

/** Gateway-specific error responses; missing routes (older services without the gateway) return a plain 404 without a JSON body. */
export const pushGatewayErrorSchema: z.ZodObject<{
  error: z.ZodEnum<{
    invalid_request: "invalid_request";
    invalid_signature: "invalid_signature";
    invalid_credential: "invalid_credential";
    device_not_registered: "device_not_registered";
    duplicate: "duplicate";
    provider_unavailable: "provider_unavailable";
    rate_limited: "rate_limited";
  }>;
}> = z.object({
  error: z.enum([
    "invalid_request",
    "invalid_signature",
    "invalid_credential",
    "device_not_registered",
    "duplicate",
    "provider_unavailable",
    "rate_limited",
  ]),
});
export type PushGatewayError = z.infer<typeof pushGatewayErrorSchema>;

// ---- Lock-screen Live Activity (ADR-0007): one per account, aggregating all computers. ----
// Plaintext contains only computer count and three counts; the leading Needs you item (title, question) is sealed by the environment using the phone's display key.
// Widget Extension reads the same key from the App Group file to decrypt; if decryption fails, only counts are shown.

/** ActivityKit attribute type name: `attributes-type` for push-to-start, matching the Swift struct name. */
export const LIVE_ACTIVITY_ATTRIBUTES_TYPE = "SigoActivityAttributes";

/** A phone's Live Activity registration: account-level installation ID and a dedicated display key (never reusing the push key). */
export const liveActivityKeySchema: z.ZodObject<{
  installation: z.ZodUUID;
  displayKey: z.ZodString;
}> = z.object({
  installation: z.uuid(),
  displayKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
});
export type LiveActivityKey = z.infer<typeof liveActivityKeySchema>;

/** Live Activity registration attached to a push registration (sent only by Live-Activity-capable iOS devices); older Host daemons ignore this field. */
export const pushRegistrationWithLiveActivitySchema: z.ZodObject<{
  registration: z.ZodUUID;
  encryptionKey: z.ZodString;
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
  doneOnlyWhenAway: z.ZodDefault<z.ZodBoolean>;
  liveActivity: z.ZodOptional<typeof liveActivityKeySchema>;
}> = pushRegistrationSchema.extend({ liveActivity: liveActivityKeySchema.optional() });
export type PushRegistrationWithLiveActivity = z.infer<
  typeof pushRegistrationWithLiveActivitySchema
>;

export function liveActivityAssociatedData(installation: string): string {
  return `Sigo live activity v1\n${installation}`;
}

/** Bot task summary sealed inside Live Activity for IOSLockScreen `scene=bots` (Decision 0053). */
export interface LiveActivityBotSummary {
  running: number;
  waiting: number;
}

/** Leading Needs you item sealed inside Live Activity. Matches Swift-side decoding. */
export interface LiveActivityFront {
  title: string;
  message: string | null;
  bots?: LiveActivityBotSummary | undefined;
}

export const liveActivityFrontSchema: z.ZodType<LiveActivityFront> = z.object({
  title: z.string(),
  message: z.string().nullable(),
  bots: z
    .object({
      running: z.number().int().min(0).max(9999),
      waiting: z.number().int().min(0).max(9999),
    })
    .optional(),
});

/** Formats the canonical Bots Live Activity copy (`IOSLockScreen` `scene=bots`, Decision 0053). */
export function formatBotLiveActivityText(running: number, waiting: number): string {
  const tasksLabel = running === 1 ? "task" : "tasks";
  const needLabel = waiting === 1 ? "needs" : "need";
  return `Bots · ${running} ${tasksLabel} running · ${waiting} ${needLabel} you`;
}

/** Per-installation cap on the sealed leading item (base64): keeps total Live Activity push size within 4 KB. */
export const MAX_SEALED_FRONT_LENGTH = 1024;
/** Maximum number of installation ciphertexts included in one computer's report: one account will not have more phones, and this caps request body size. */
export const MAX_LIVE_ACTIVITY_INSTALLATIONS = 6;

const count = z.number().int().min(0).max(9999);

export const liveActivityCountsSchema: z.ZodObject<{
  waiting: z.ZodNumber;
  working: z.ZodNumber;
  doneToday: z.ZodNumber;
}> = z.object({ waiting: count, working: count, doneToday: count }).strict();
export type LiveActivityCounts = z.infer<typeof liveActivityCountsSchema>;

/**
 * Environment `PUT live-activity`: this computer's current counts and ciphertexts for the leading Needs you item (one per installation).
 * `since` is when that item entered Needs you; the gateway uses it only to pick the leading item across computers and never sends it to APNs.
 */
export const liveActivityReportSchema: z.ZodObject<{
  counts: typeof liveActivityCountsSchema;
  front: z.ZodNullable<
    z.ZodObject<{
      since: z.ZodNumber;
      sealed: z.ZodRecord<z.ZodUUID, z.ZodBase64>;
    }>
  >;
}> = z
  .object({
    counts: liveActivityCountsSchema,
    front: z
      .object({
        since: z.number().int().nonnegative(),
        sealed: z
          .record(z.uuid(), z.base64().min(40).max(MAX_SEALED_FRONT_LENGTH))
          .refine((sealed) => Object.keys(sealed).length <= MAX_LIVE_ACTIVITY_INSTALLATIONS),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type LiveActivityReport = z.infer<typeof liveActivityReportSchema>;

/**
 * Live Activity `content-state`: matches `SigoActivityAttributes.ContentState` fields in Swift.
 * `front` is the leading item sealed for this installation, or null if nothing needs you or no key is registered for this installation.
 */
export interface LiveActivityState {
  computers: number;
  waiting: number;
  working: number;
  doneToday: number;
  front: string | null;
}

/** APNs environment that issued the Live Activity token: must match the build's `aps-environment` or sending to the wrong host yields BadDeviceToken. */
export const APNS_ENVIRONMENTS = ["sandbox", "production"] as const;
export type ApnsEnvironment = (typeof APNS_ENVIRONMENTS)[number];

const apnsToken = z.string().regex(/^[0-9a-fA-F]{32,512}$/);

/**
 * Phone (account session) `PUT /v1/live-activity/installations/<installation>`: register or update the push-to-start token
 * and the active Live Activity update token. `activity: null` indicates the Live Activity ended (dismissed by user or ended by system).
 */
export const liveActivityInstallationSchema: z.ZodObject<{
  apnsEnvironment: z.ZodEnum<{ sandbox: "sandbox"; production: "production" }>;
  startToken: z.ZodOptional<z.ZodString>;
  activity: z.ZodOptional<z.ZodNullable<z.ZodObject<{ token: z.ZodString }>>>;
}> = z
  .object({
    apnsEnvironment: z.enum(APNS_ENVIRONMENTS),
    startToken: apnsToken.optional(),
    activity: z.object({ token: apnsToken }).strict().nullable().optional(),
  })
  .strict();
export type LiveActivityInstallation = z.infer<typeof liveActivityInstallationSchema>;

/**
 * Installation registration response. `active: false` means the gateway considers the Live Activity ended or counts zeroed, so the app may end it locally.
 * Older services omit `active`, in which case the app treats state as unknown and leaves local Live Activities untouched.
 */
export const liveActivityRegisteredSchema: z.ZodObject<{
  registered: z.ZodLiteral<true>;
  active: z.ZodOptional<z.ZodBoolean>;
}> = z.object({ registered: z.literal(true), active: z.boolean().optional() });
export type LiveActivityRegistered = z.infer<typeof liveActivityRegisteredSchema>;

export const LIVE_ACTIVITY_INSTALLATIONS_PREFIX = "/v1/live-activity/installations/";

export function liveActivityInstallationPath(installation: string): string {
  return LIVE_ACTIVITY_INSTALLATIONS_PREFIX + encodeURIComponent(installation);
}

export function readLiveActivityInstallationPath(pathname: string): string | undefined {
  if (!pathname.startsWith(LIVE_ACTIVITY_INSTALLATIONS_PREFIX)) return;
  const installation = pathname.slice(LIVE_ACTIVITY_INSTALLATIONS_PREFIX.length);
  return z.uuid().safeParse(installation).success ? installation : undefined;
}

/** Account-level mobile push token registration route (ADR-0052): lets mobile-only accounts without linked computers receive Workspace pushes. */
export const ACCOUNT_PUSH_DEVICES_PREFIX = "/v1/push/account-devices/";

export function accountPushDevicePath(device: string): string {
  return ACCOUNT_PUSH_DEVICES_PREFIX + encodeURIComponent(device);
}

export function readAccountPushDevicePath(pathname: string): string | undefined {
  if (!pathname.startsWith(ACCOUNT_PUSH_DEVICES_PREFIX)) return;
  const device = pathname.slice(ACCOUNT_PUSH_DEVICES_PREFIX.length);
  return z.uuid().safeParse(device).success ? device : undefined;
}

// ---- Self-hosted services via the official gateway (ADR-0007, SIGO-83) ----
// The official app registers an installation with the official gateway (installation ID + installation secret known only to the phone)
// and issues one push credential per computer (per push registration). The credential is sent to the computer end-to-end encrypted inside the push registration;
// a self-hosted service's Host daemon uses it to submit sealed deliveries and Live Activity reports to the official gateway.
// The gateway authenticates only by credential (ignoring the origin server) and rate-limits per credential; credentials are revoked when the computer revokes the device or the app signs out.
// The gateway stores only SHA-256 hashes of installation secrets and credentials, never plaintext.

/** 32-byte random secret encoded as base64url: used for both installation secrets and push credentials. */
const gatewaySecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const pushInstallationSecretSchema: z.ZodString = gatewaySecret;
export const pushCredentialSchema: z.ZodString = gatewaySecret;

export const PUSH_INSTALLATIONS_PREFIX = "/v1/push/installations/";
export const PUSH_CREDENTIAL_PATH = "/v1/push/credential";

/** Routes called by the phone (with installation secret): `DELETE` the whole installation, `POST credentials` to issue a credential, `PUT live-activity` to register Live Activity tokens. */
export interface PushInstallationRoute {
  installation: string;
  action: "installation" | "credentials" | "live-activity";
}

export function pushInstallationPath(
  installation: string,
  ...rest: [] | ["credentials"] | ["live-activity"]
): string {
  return PUSH_INSTALLATIONS_PREFIX + [installation, ...rest].map(encodeURIComponent).join("/");
}

export function readPushInstallationPath(pathname: string): PushInstallationRoute | undefined {
  if (!pathname.startsWith(PUSH_INSTALLATIONS_PREFIX)) return;
  const [installation, action, extra] = pathname.slice(PUSH_INSTALLATIONS_PREFIX.length).split("/");
  if (!installation || !z.uuid().safeParse(installation).success || extra !== undefined) return;
  if (action === undefined) return { installation, action: "installation" };
  if (action === "credentials" || action === "live-activity") return { installation, action };
}

/** Routes called by Host daemon (with push credential): `DELETE` the credential itself, `POST send` / `receipts`, `PUT` / `DELETE live-activity`. */
export type PushCredentialAction = "credential" | "send" | "receipts" | "live-activity";

export function pushCredentialPath(
  ...rest: [] | ["send"] | ["receipts"] | ["live-activity"]
): string {
  return [PUSH_CREDENTIAL_PATH, ...rest].join("/");
}

export function readPushCredentialPath(pathname: string): PushCredentialAction | undefined {
  if (pathname === PUSH_CREDENTIAL_PATH) return "credential";
  if (!pathname.startsWith(`${PUSH_CREDENTIAL_PATH}/`)) return;
  const action = pathname.slice(PUSH_CREDENTIAL_PATH.length + 1);
  if (action === "send" || action === "receipts" || action === "live-activity") return action;
}

/**
 * Phone `POST installations/<installation>/credentials`: issue a credential for one push registration (one computer).
 * Re-issuing for the same registration rotates the credential (invalidating the previous one) and updates the token.
 * The first issuance creates the installation and locks in its installation secret.
 */
export const pushCredentialRequestSchema: z.ZodObject<{
  registration: z.ZodUUID;
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
}> = pushRegistrationSchema.pick({ registration: true, token: true, platform: true }).strict();
export type PushCredentialRequest = z.infer<typeof pushCredentialRequestSchema>;

export const pushCredentialIssuedSchema: z.ZodObject<{ credential: z.ZodString }> = z.object({
  credential: pushCredentialSchema,
});

/** Credential attached to a push registration: which official gateway issued it and the credential itself. Only sent by the official app signed into a self-hosted service. */
export const gatewayCredentialSchema: z.ZodObject<{
  gateway: z.ZodString;
  credential: z.ZodString;
}> = z
  .object({
    gateway: z
      .string()
      .max(256)
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            url.origin === value &&
            (url.protocol === "https:" ||
              (url.protocol === "http:" && url.hostname === "127.0.0.1"))
          );
        } catch {
          return false;
        }
      }),
    credential: pushCredentialSchema,
  })
  .strict();
export type GatewayCredential = z.infer<typeof gatewayCredentialSchema>;

/** Push registration extended with Live Activity registration and an official gateway credential; older Host daemons ignore both fields. */
export const pushRegistrationForGatewaySchema: z.ZodObject<{
  registration: z.ZodUUID;
  encryptionKey: z.ZodString;
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
  doneOnlyWhenAway: z.ZodDefault<z.ZodBoolean>;
  liveActivity: z.ZodOptional<typeof liveActivityKeySchema>;
  gatewayCredential: z.ZodOptional<typeof gatewayCredentialSchema>;
}> = pushRegistrationWithLiveActivitySchema.extend({
  gatewayCredential: gatewayCredentialSchema.optional(),
});
export type PushRegistrationForGateway = z.infer<typeof pushRegistrationForGatewaySchema>;
/** Registration input shape: `doneOnlyWhenAway` may be omitted (older app versions). */
export type PushRegistrationForGatewayInput = z.input<typeof pushRegistrationForGatewaySchema>;

/** Credential `POST send`: device is determined by the credential, so the request carries only the forward ID and sealed message. */
export const pushCredentialSendSchema: z.ZodObject<{
  id: z.ZodUUID;
  message: typeof sealedPushMessageSchema;
}> = z.object({ id: z.uuid(), message: sealedPushMessageSchema }).strict();

/**
 * `POST /v1/notifications/email-test`: an operator sends one test email through the configured `EmailSender` to prove
 * delivery end to end (development and staging). Requires an Account session plus the Cloud admin secret header.
 */
export const EMAIL_TEST_PATH = "/v1/notifications/email-test";

export const emailTestRequestSchema: z.ZodObject<{ to: z.ZodEmail }> = z.object({
  to: z.email(),
});
export type EmailTestRequest = z.infer<typeof emailTestRequestSchema>;

export const emailTestResponseSchema: z.ZodObject<{
  status: z.ZodEnum<{
    sent: "sent";
    skipped: "skipped";
    rate_limited: "rate_limited";
    failed: "failed";
  }>;
  messageId: z.ZodOptional<z.ZodString>;
}> = z.object({
  status: z.enum(["sent", "skipped", "rate_limited", "failed"]),
  messageId: z.string().optional(),
});
export type EmailTestResponse = z.infer<typeof emailTestResponseSchema>;

// ---- Account-level Workspace push notifications (ADR-0052, SIGO-593) ----
// Sent by the API Worker through the existing Expo Push channel for verified-email Workspace invitations and
// ownership transfer requests. Never carries secret join tokens; tapping opens IOSWorkspaceJoin or Inbox.

export const workspaceInvitationPushPayloadSchema: z.ZodObject<{
  kind: z.ZodLiteral<"workspace_invitation">;
  service: z.ZodString;
  workspaceId: z.ZodString;
  workspaceName: z.ZodString;
  invitationId: z.ZodString;
}> = z.object({
  kind: z.literal("workspace_invitation"),
  service: z.string().min(1),
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  invitationId: z.string().min(1),
});

export const workspaceTransferPushPayloadSchema: z.ZodObject<{
  kind: z.ZodLiteral<"workspace_transfer">;
  service: z.ZodString;
  workspaceId: z.ZodString;
  workspaceName: z.ZodString;
  transferId: z.ZodString;
}> = z.object({
  kind: z.literal("workspace_transfer"),
  service: z.string().min(1),
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  transferId: z.string().min(1),
});

export const workspacePushPayloadSchema: z.ZodDiscriminatedUnion<
  [typeof workspaceInvitationPushPayloadSchema, typeof workspaceTransferPushPayloadSchema]
> = z.discriminatedUnion("kind", [
  workspaceInvitationPushPayloadSchema,
  workspaceTransferPushPayloadSchema,
]);
export type WorkspacePushPayload = z.infer<typeof workspacePushPayloadSchema>;

/** Locate a Workspace push payload in an OS notification payload (`data`, `body`, `dataString`, or JSON string). */
export function findWorkspacePushPayload(
  payload: unknown,
  depth = 0,
): WorkspacePushPayload | undefined {
  let value = payload;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  const parsed = workspacePushPayloadSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  if (depth > 2 || typeof value !== "object" || value === null) return undefined;
  for (const field of ["data", "body", "dataString"]) {
    if (field in value) {
      const found = findWorkspacePushPayload(Reflect.get(value, field), depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}
