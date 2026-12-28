import { createCipheriv, createHash, randomBytes } from "node:crypto";

import type {
  InboxEntry,
  InboxRequest,
  InboxResolution,
  TerminalReference,
} from "@sigo/terminals/contract";
import { z } from "zod";

import {
  MAX_SEALED_FRONT_LENGTH,
  MAX_SEALED_PUSH_LENGTH,
  PUSH_BOT_QUESTION_CATEGORY,
  PUSH_PLACEHOLDER,
  PUSH_REQUEST_CATEGORY,
  pushAssociatedData,
  pushRegistrationSchema,
  type BotPushCategory,
  type BotPushOption,
  type LiveActivityFront,
  type PushAlertState,
  type PushContent,
  type PushPlatform,
  type PushRegistration,
  type SealedPushMessage,
} from "./contract.ts";
import type { PushGatewayConfig } from "./push-gateway-client.ts";

/**
 * How push notifications are sent. Multiple paths coexist during transition: when `gateway` is configured and the phone
 * attached an official gateway credential (official app signed in to a self-hosted service), deliveries use that credential via the official gateway;
 * otherwise, if the linked service has a gateway, device registrations sync to it and deliveries route through it;
 * if the service has no gateway (legacy) or no account is linked, notifications go directly to Expo Push.
 */
export interface NotificationsOptions {
  /** Direct Expo Push origin: accepts only https://exp.host and localhost test origins. */
  expoOrigin?: string | undefined;
  expoAccessToken?: string | undefined;
  gateway?: PushGatewayConfig | undefined;
  /** Access startup reconciles orphaned registrations inside its attached transaction. */
  accessPrunesRegistrations?: boolean;
}

/** Single Bot DecisionCard alert candidate produced by the host environment (Host daemon). */
export interface BotPushAlert {
  readonly key: string;
  readonly category: BotPushCategory;
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly cardId: string;
  readonly cardVersion: number;
  readonly taskId?: string | undefined;
  readonly taskNumber?: number | undefined;
  readonly title: string;
  readonly message: string;
  readonly tail?: readonly string[] | undefined;
  readonly options?: readonly BotPushOption[] | undefined;
  readonly createdAt: number;
  readonly resolved: boolean;
}

/** Counts of the Local Tasks of all Bots for iOS Live Activity (`IOSLockScreen` `scene=bots`, Decision 0053). */
export interface BotLiveActivitySummary {
  readonly running: number;
  readonly waiting: number;
  readonly frontTitle?: string | undefined;
  readonly frontMessage?: string | undefined;
  readonly frontSince?: number | undefined;
}

/** Narrow port connecting `@sigo/bots` alerts and Live Activity counts into `Notifications`. */
export interface BotPushSource {
  listAlerts(): readonly BotPushAlert[];
  liveActivity(): BotLiveActivitySummary;
  subscribe(listener: () => void): () => void;
}

/** Three things the push loop asks of the environment: whether a terminal is actively viewed on a device, whether the computer is unattended, and trailing screen lines. */
export interface PushContext {
  /** True while a Trusted device is actively viewing this terminal in the foreground; suppresses push notifications. */
  viewing(reference: TerminalReference): boolean;
  /**
   * True when no one is using the computer: desktop reports screen lock/idle, or no desktop reports away presence at all (CLI host).
   * Devices registered with "Notify only when away" receive Done alerts only when this is true.
   */
  away(): boolean;
  /** Up to `lines` trailing lines from the terminal screen; returns an empty array if unreadable. */
  tail(reference: TerminalReference, lines: number, signal: AbortSignal): Promise<string[]>;
  /** Optional Bot alert and Live Activity source wired by Host daemon (SIGO-378). */
  bots?: BotPushSource | undefined;
}

export const gatewayRowSchema: z.ZodObject<{
  device: z.ZodString;
  service: z.ZodString;
  token: z.ZodString;
  platform: z.ZodString;
}> = z.object({
  device: z.string(),
  service: z.string(),
  token: z.string(),
  platform: z.string(),
});
export const ticketSchema: z.ZodObject<{
  status: z.ZodEnum<{ ok: "ok"; error: "error" }>;
  id: z.ZodOptional<z.ZodString>;
  details: z.ZodOptional<z.ZodObject<{ error: z.ZodOptional<z.ZodString> }>>;
}> = z.object({
  status: z.enum(["ok", "error"]),
  id: z.string().optional(),
  details: z.object({ error: z.string().optional() }).optional(),
});

export type Recipient = PushRegistration & {
  device: string;
  registeredAt: number;
  doneOnlyWhenAway: boolean;
};

export const recipientSchema: z.ZodType<Recipient> = pushRegistrationSchema.extend({
  device: z.string(),
  registeredAt: z.number().int(),
  // SQLite has no boolean type: stored as 0 / 1.
  doneOnlyWhenAway: z
    .number()
    .int()
    .transform((value) => value !== 0),
});
export const receiptRequestSchema: z.ZodObject<{
  id: z.ZodUUID;
  device: z.ZodString;
  ticket: z.ZodString;
  token: z.ZodString;
  via: z.ZodString;
}> = z.object({
  id: z.uuid(),
  device: z.string(),
  ticket: z.string(),
  token: z.string(),
  via: z.string(),
});
/** Minimum wake interval when receipts are pending. */
export const RECEIPT_MIN_WAIT_MS: number = 1000;
export const PUSH_TTL_SECONDS: number = 24 * 60 * 60;
export const RECEIPT_RETRY_MS: number = 60_000;
/** Maximum number of trailing screen lines included in a notification. */
export const TAIL_LINES: number = 6;
/** Bytes added by the AES-GCM IV and auth tag beyond the plaintext. */
export const SEAL_OVERHEAD_BYTES: number = 12 + 16;
/** Maximum plaintext byte length before sealing and base64 encoding. */
export const MAX_PUSH_PLAINTEXT_BYTES: number =
  (MAX_SEALED_PUSH_LENGTH / 4) * 3 - SEAL_OVERHEAD_BYTES;

/**
 * Three alert tiers: Needs you interrupts focus (time-sensitive), Error uses normal alert (active), Done enters notification center silently (passive).
 */
export const ALERT_TIERS: Record<
  PushAlertState,
  { interruptionLevel: "time-sensitive" | "active" | "passive"; priority: "high" | "normal" }
> = {
  blocked: { interruptionLevel: "time-sensitive", priority: "high" },
  error: { interruptionLevel: "active", priority: "high" },
  done: { interruptionLevel: "passive", priority: "normal" },
};

export function referenceKey({ environmentId, coreId, terminalId }: TerminalReference): string[] {
  return [environmentId, coreId, terminalId];
}

export function sameReference(a: TerminalReference, b: TerminalReference): boolean {
  return referenceKey(a).join("\n") === referenceKey(b).join("\n");
}

export function requestKey({ reference, createdAt, turn }: InboxRequest): string {
  return JSON.stringify([...referenceKey(reference), createdAt, turn]);
}

/**
 * Opaque replacement key for the same request (iOS `apns-collapse-id` max 64 bytes, also used as Android notification tag):
 * shared by the original alert, snooze reminder re-push, and "handled elsewhere" replacement so newer alerts replace older ones.
 */
export function collapseOf(request: InboxRequest): string {
  return createHash("sha256").update(requestKey(request)).digest("base64url").slice(0, 32);
}

/** Withdraw delivered alerts when the request resolves to any of these statuses. */
export const WITHDRAWN: ReadonlySet<InboxResolution["status"]> = new Set([
  "handled",
  "superseded",
  "terminal_unavailable",
]);

/** Opaque grouping identifier shared by notifications for the same terminal (does not expose address). */
export function threadOf(reference: TerminalReference): string {
  return createHash("sha256")
    .update(JSON.stringify(referenceKey(reference)))
    .digest("base64url")
    .slice(0, 22);
}

export interface Alert {
  state: PushAlertState;
  /** Deduplication key: request identity for blocked, or (terminal, turn, state) for error / done. */
  key: string;
  /** Target verified when tapping the alert: the request for blocked, or the terminal otherwise. */
  target: InboxRequest | { terminal: TerminalReference };
}

export function baseAlert(entry: InboxEntry): Alert | undefined {
  if (entry.state === "needs_you") {
    // Needs-you entries without full request identity cannot be verified; do not push.
    if (!entry.request) return;
    return { state: "blocked", key: requestKey(entry.request), target: entry.request };
  }
  if (entry.state === "error" || entry.state === "done") {
    return {
      state: entry.state,
      key: JSON.stringify([...referenceKey(entry.reference), entry.turn, entry.state]),
      target: { terminal: entry.reference },
    };
  }
}

/**
 * Verification on tapping an alert: blocked verifies whether the request is still current; error / done have no request to handle,
 * so if the terminal is still live it resolves as current and opens the terminal directly.
 */
export function resolveAlert(
  target: InboxRequest | TerminalReference,
  resolve: (target: InboxRequest | TerminalReference) => InboxResolution,
): InboxResolution {
  const resolution = resolve(target);
  if ("reference" in target || resolution.status !== "handled") return resolution;
  return { status: "current", reference: target };
}

/** Follow-up push when a snooze expires: deduplication key includes the reminder timestamp so each device is alerted once more. */
export function reminderKey(key: string, remindedAt: number): string {
  return JSON.stringify([key, "remind", remindedAt]);
}

/**
 * Alerts eligible to push for this entry right now (filtered by Inbox marks): muted, read, and actively snoozed entries are skipped;
 * when a snooze has fired and the request is still current, emit a follow-up alert in addition to the original.
 */
export function alertsOf(entry: InboxEntry): Alert[] {
  const { mark } = entry;
  if (mark.muted || mark.read || mark.snoozedUntil !== null) return [];
  const alert = baseAlert(entry);
  if (!alert) return [];
  return mark.remindedAt === null
    ? [alert]
    : [alert, { ...alert, key: reminderKey(alert.key, mark.remindedAt) }];
}

export const encoder: TextEncoder = new TextEncoder();

export function byteLength(content: PushContent): number {
  return encoder.encode(JSON.stringify(content)).length;
}

/** Truncate by UTF-16 code units without splitting surrogate pairs. */
export function shorten(text: string, length: number): string {
  const cut = text.slice(0, Math.max(length, 0));
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * Shrinks content so the sealed payload fits within the byte limit: drops trailing lines starting from the oldest first,
 * then truncates the prompt message, and finally truncates the title.
 */
export function fitPushContent(
  content: PushContent,
  maxBytes: number = MAX_PUSH_PLAINTEXT_BYTES,
): PushContent {
  const fitted = { ...content, tail: [...content.tail] };
  while (byteLength(fitted) > maxBytes && fitted.tail.length) fitted.tail.shift();
  for (const field of ["message", "title"] as const) {
    let excess = byteLength(fitted) - maxBytes;
    for (let text = fitted[field]; excess > 0 && text; text = fitted[field]) {
      // Each code unit is at most 3 bytes (excluding JSON escaping); estimate from excess and tighten iteratively, reserving 1 unit for the ellipsis.
      const kept = shorten(text, text.length - Math.ceil(excess / 3) - 1);
      if (field === "message") fitted.message = kept ? kept + "…" : null;
      else fitted.title = kept ? kept + "…" : "";
      excess = byteLength(fitted) - maxBytes;
    }
  }
  return fitted;
}

/** AES-256-GCM sealing: iv | ciphertext | tag, encoded as base64. */
export function sealWith(key: string, associatedData: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  cipher.setAAD(Buffer.from(associatedData));
  return Buffer.concat([
    iv,
    cipher.update(plaintext, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}

export function seal(
  registration: PushRegistration,
  content: PushContent,
): { registration: string; sealed: string } {
  const sealed = sealWith(
    registration.encryptionKey,
    pushAssociatedData(registration.registration),
    JSON.stringify(content),
  );
  return { registration: registration.registration, sealed };
}

/** Plaintext byte limit for the front Live Activity item: sealed base64 must stay within MAX_SEALED_FRONT_LENGTH. */
export const MAX_FRONT_PLAINTEXT_BYTES: number =
  (MAX_SEALED_FRONT_LENGTH / 4) * 3 - SEAL_OVERHEAD_BYTES;

/** Shrinks the front item to fit Live Activity limits: truncates the message first, then the title. */
export function fitLiveActivityFront(
  front: LiveActivityFront,
  maxBytes: number = MAX_FRONT_PLAINTEXT_BYTES,
): LiveActivityFront {
  const fitted = { ...front };
  const size = () => encoder.encode(JSON.stringify(fitted)).length;
  for (const field of ["message", "title"] as const) {
    for (let text = fitted[field], excess = size() - maxBytes; excess > 0 && text;) {
      const kept = shorten(text, text.length - Math.ceil(excess / 3) - 1);
      if (field === "message") fitted.message = kept ? kept + "…" : null;
      else fitted.title = kept ? kept + "…" : "";
      text = fitted[field];
      excess = size() - maxBytes;
    }
  }
  return fitted;
}

/** Calendar date in the computer's local timezone: "Done today" resets across midnight using this. */
export function localDay(now: number): string {
  const date = new Date(now);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function nextMidnight(now: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
}

export const BOT_ALERT_TIERS: Record<
  BotPushCategory,
  { interruptionLevel: "time-sensitive" | "active"; priority: "high" }
> = {
  guardrail: { interruptionLevel: "time-sensitive", priority: "high" },
  question: { interruptionLevel: "time-sensitive", priority: "high" },
  delivery: { interruptionLevel: "active", priority: "high" },
  pairing: { interruptionLevel: "active", priority: "high" },
  error: { interruptionLevel: "active", priority: "high" },
};

export function botCollapseOf(key: string): string {
  return createHash("sha256").update(key).digest("base64url").slice(0, 32);
}

export function botThreadOf(environmentId: string, botId: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["bot", environmentId, botId]))
    .digest("base64url")
    .slice(0, 22);
}

/**
 * Builds an Expo Push message. iOS sends placeholder copy with `mutableContent` so the Notification Service Extension decrypts and rewrites it;
 * Android sends a data-only message that the app decrypts before displaying. No title, prompt, or terminal content appears in cleartext fields.
 */
export function pushMessage(
  recipient: { token: string; platform: PushPlatform },
  envelope: { registration: string; sealed: string },
  content: Pick<PushContent, "state" | "collapse" | "bot">,
  badge: number,
): { to: string } & SealedPushMessage {
  // "Handled elsewhere" quietly replaces the original notification (passive), but must use high priority: APNs priority 5 may be delayed or dropped by iOS,
  // leaving the original notification on the lock screen (verified on device in SIGO-80; priority 10 + passive replaces in place).
  const botCategory = content.bot?.category;
  const tier =
    content.state === "handled"
      ? ({ interruptionLevel: "passive", priority: "high" } as const)
      : botCategory !== undefined
        ? BOT_ALERT_TIERS[botCategory]
        : ALERT_TIERS[content.state];
  const common = {
    to: recipient.token,
    ttl: PUSH_TTL_SECONDS,
    priority: tier.priority,
    data: envelope,
  };
  // Android uses data messages; replacement relies on the app using `collapse` as the tag after decryption, since Expo's tag field has no effect.
  if (recipient.platform === "android") return common;
  // Lock-screen quick-reply actions are strictly restricted to terminal blocked requests and Bot `question` cards (Decision 0053).
  const categoryId =
    content.state === "handled"
      ? undefined
      : botCategory !== undefined
        ? botCategory === "question"
          ? PUSH_BOT_QUESTION_CATEGORY
          : undefined
        : content.state === "blocked"
          ? PUSH_REQUEST_CATEGORY
          : undefined;
  return {
    ...common,
    title: PUSH_PLACEHOLDER.title,
    body: PUSH_PLACEHOLDER.body,
    mutableContent: true,
    interruptionLevel: tier.interruptionLevel,
    badge,
    ...(categoryId !== undefined && { categoryId }),
    ...(content.collapse && { collapseId: content.collapse }),
  };
}

/**
 * Delete push registrations when a device is revoked: Access attaches `notifications.sqlite` in the revocation transaction and deletes that device's row,
 * cascading to undelivered deliveries via foreign key (same semantics as `Notifications.revoke`).
 */
export const PUSH_REGISTRATION_CASCADE = {
  name: "notifications",
  file: "notifications.sqlite",
  table: "registrations",
  column: "device",
} as const;
