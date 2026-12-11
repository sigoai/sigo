import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  compareInboxEntries,
  inboxRequestSchema,
  terminalReferenceSchema,
  type InboxEntry,
  type InboxRequest,
  type InboxResolution,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { z } from "zod";

import {
  deliverySchema,
  formatBotLiveActivityText,
  liveActivityAssociatedData,
  MAX_LIVE_ACTIVITY_INSTALLATIONS,
  MAX_SEALED_FRONT_LENGTH,
  MAX_SEALED_PUSH_LENGTH,
  PUSH_BOT_QUESTION_CATEGORY,
  PUSH_PLACEHOLDER,
  PUSH_REQUEST_CATEGORY,
  pushAssociatedData,
  pushGatewayPath,
  pushRegistrationSchema,
  botPushTargetSchema,
  type BotPushCategory,
  type BotPushOption,
  type BotPushTarget,
  type PushAlertState,
  type PushContent,
  type PushPlatform,
  type LiveActivityFront,
  type LiveActivityReport,
  type PushRegistration,
  type PushRegistrationForGatewayInput,
  type SealedPushMessage,
} from "./contract.ts";
import {
  CREDENTIAL_VIA_PREFIX,
  GatewayCredentials,
  LIVE_ACTIVITY_HEARTBEAT_MS,
} from "./gateway-credentials.ts";
import type { InboxProjectionOrigin, InboxSource } from "./inbox-marks.ts";
import { PushGatewayClient, type PushGatewayConfig } from "./push-gateway-client.ts";

export {
  InboxMarks,
  SNOOZE_MS,
  type InboxMarksOptions,
  type InboxProjectionOrigin,
  type InboxSource,
} from "./inbox-marks.ts";
export type { PushGatewayConfig } from "./push-gateway-client.ts";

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

/** Aggregated Bot task counts for iOS Live Activity (`IOSLockScreen` `scene=bots`, Decision 0053). */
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

const gatewayRowSchema = z.object({
  device: z.string(),
  service: z.string(),
  token: z.string(),
  platform: z.string(),
});
const ticketSchema = z.object({
  status: z.enum(["ok", "error"]),
  id: z.string().optional(),
  details: z.object({ error: z.string().optional() }).optional(),
});

const recipientSchema = pushRegistrationSchema.extend({
  device: z.string(),
  registeredAt: z.number().int(),
  // SQLite has no boolean type: stored as 0 / 1.
  doneOnlyWhenAway: z
    .number()
    .int()
    .transform((value) => value !== 0),
});
type Recipient = z.infer<typeof recipientSchema>;
const receiptRequestSchema = z.object({
  id: z.uuid(),
  device: z.string(),
  ticket: z.string(),
  token: z.string(),
  via: z.string(),
});
/** Minimum wake interval when receipts are pending. */
const RECEIPT_MIN_WAIT_MS = 1000;
const PUSH_TTL_SECONDS = 24 * 60 * 60;
const RECEIPT_RETRY_MS = 60_000;
/** Maximum number of trailing screen lines included in a notification. */
const TAIL_LINES = 6;
/** Bytes added by the AES-GCM IV and auth tag beyond the plaintext. */
const SEAL_OVERHEAD_BYTES = 12 + 16;
/** Maximum plaintext byte length before sealing and base64 encoding. */
const MAX_PUSH_PLAINTEXT_BYTES = (MAX_SEALED_PUSH_LENGTH / 4) * 3 - SEAL_OVERHEAD_BYTES;

/**
 * Three alert tiers: Needs you interrupts focus (time-sensitive), Error uses normal alert (active), Done enters notification center silently (passive).
 */
const ALERT_TIERS: Record<
  PushAlertState,
  { interruptionLevel: "time-sensitive" | "active" | "passive"; priority: "high" | "normal" }
> = {
  blocked: { interruptionLevel: "time-sensitive", priority: "high" },
  error: { interruptionLevel: "active", priority: "high" },
  done: { interruptionLevel: "passive", priority: "normal" },
};

function referenceKey({ environmentId, coreId, address }: TerminalReference) {
  return [environmentId, coreId, address];
}

function sameReference(a: TerminalReference, b: TerminalReference) {
  return referenceKey(a).join("\n") === referenceKey(b).join("\n");
}

function requestKey({ reference, createdAt, turn }: InboxRequest) {
  return JSON.stringify([...referenceKey(reference), createdAt, turn]);
}

/**
 * Opaque replacement key for the same request (iOS `apns-collapse-id` max 64 bytes, also used as Android notification tag):
 * shared by the original alert, snooze reminder re-push, and "handled elsewhere" replacement so newer alerts replace older ones.
 */
function collapseOf(request: InboxRequest) {
  return createHash("sha256").update(requestKey(request)).digest("base64url").slice(0, 32);
}

/** Withdraw delivered alerts when the request resolves to any of these statuses. */
const WITHDRAWN: ReadonlySet<InboxResolution["status"]> = new Set([
  "handled",
  "superseded",
  "terminal_unavailable",
]);

/** Opaque grouping identifier shared by notifications for the same terminal (does not expose address). */
function threadOf(reference: TerminalReference) {
  return createHash("sha256")
    .update(JSON.stringify(referenceKey(reference)))
    .digest("base64url")
    .slice(0, 22);
}

interface Alert {
  state: PushAlertState;
  /** Deduplication key: request identity for blocked, or (terminal, turn, state) for error / done. */
  key: string;
  /** Target verified when tapping the alert: the request for blocked, or the terminal otherwise. */
  target: InboxRequest | { terminal: TerminalReference };
}

function baseAlert(entry: InboxEntry): Alert | undefined {
  if (entry.state === "blocked") {
    // Blocked entries without full request identity cannot be verified; do not push.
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
function reminderKey(key: string, remindedAt: number) {
  return JSON.stringify([key, "remind", remindedAt]);
}

/**
 * Alerts eligible to push for this entry right now (filtered by Inbox marks): muted, read, and actively snoozed entries are skipped;
 * when a snooze has fired and the request is still current, emit a follow-up alert in addition to the original.
 */
function alertsOf(entry: InboxEntry): Alert[] {
  const { mark } = entry;
  if (mark.muted || mark.read || mark.snoozedUntil !== null) return [];
  const alert = baseAlert(entry);
  if (!alert) return [];
  return mark.remindedAt === null
    ? [alert]
    : [alert, { ...alert, key: reminderKey(alert.key, mark.remindedAt) }];
}

const encoder = new TextEncoder();

function byteLength(content: PushContent) {
  return encoder.encode(JSON.stringify(content)).length;
}

/** Truncate by UTF-16 code units without splitting surrogate pairs. */
function shorten(text: string, length: number) {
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
function sealWith(key: string, associatedData: string, plaintext: string) {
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

function seal(registration: PushRegistration, content: PushContent) {
  const sealed = sealWith(
    registration.encryptionKey,
    pushAssociatedData(registration.registration),
    JSON.stringify(content),
  );
  return { registration: registration.registration, sealed };
}

/** Plaintext byte limit for the front Live Activity item: sealed base64 must stay within MAX_SEALED_FRONT_LENGTH. */
const MAX_FRONT_PLAINTEXT_BYTES = (MAX_SEALED_FRONT_LENGTH / 4) * 3 - SEAL_OVERHEAD_BYTES;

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
function localDay(now: number) {
  const date = new Date(now);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function nextMidnight(now: number) {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
}

const BOT_ALERT_TIERS: Record<
  BotPushCategory,
  { interruptionLevel: "time-sensitive" | "active"; priority: "high" }
> = {
  guardrail: { interruptionLevel: "time-sensitive", priority: "high" },
  question: { interruptionLevel: "time-sensitive", priority: "high" },
  delivery: { interruptionLevel: "active", priority: "high" },
  error: { interruptionLevel: "active", priority: "high" },
};

function botCollapseOf(key: string): string {
  return createHash("sha256").update(key).digest("base64url").slice(0, 32);
}

function botThreadOf(environmentId: string, botId: string): string {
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

export class Notifications {
  readonly #db: DatabaseSync;
  /** Last Live Activity payload reported to the gateway (in-memory only): unchanged payloads re-report only on heartbeat. */
  #liveActivity: { service: string; signature: string; at: number } | undefined;
  readonly #provider: URL;
  readonly #accessToken: string | undefined;
  readonly #gateway: PushGatewayClient | undefined;
  /** Official gateway credentials attached by phones signed in to a self-hosted service; unused when calling Expo directly. */
  readonly #credentials: GatewayCredentials | undefined;
  /** Wakes the push loop on projection changes, new registrations, device revocations, or pending deliveries. */
  #wake = new AbortController();
  /** Baseline of known historical states synced via initial/reconnect/missed snapshots: never re-sent as new alerts (SIGO-261). */
  readonly #snapshotBaseline = new Set<string>();
  /** Keys of new entries confirmed via live `origin === "event"` updates, preventing an interleaving snapshot before async send from swallowing them into the baseline. */
  readonly #confirmedEventKeys = new Set<string>();

  constructor(directory: string, options: NotificationsOptions = {}) {
    this.#accessToken = options.expoAccessToken;
    this.#gateway = options.gateway && new PushGatewayClient(options.gateway);
    this.#provider = new URL(options.expoOrigin ?? "https://exp.host");
    if (
      this.#provider.origin !== "https://exp.host" &&
      !(this.#provider.protocol === "http:" && this.#provider.hostname === "127.0.0.1")
    )
      throw new Error("Invalid Expo Push origin.");
    this.#db = new DatabaseSync(join(directory, "notifications.sqlite"));
    this.#db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS registrations (
        device TEXT PRIMARY KEY, registration TEXT NOT NULL, key TEXT NOT NULL, token TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES registrations(device) ON DELETE CASCADE,
        request_key TEXT NOT NULL, request TEXT NOT NULL, state TEXT NOT NULL,
        ticket TEXT, receipt_due INTEGER, sent_to TEXT NOT NULL, sent_at INTEGER NOT NULL,
        read_at INTEGER, handled_at INTEGER,
        UNIQUE (device, request_key)
      );
    `);
    // Columns added in SIGO-76: registration platform and timestamp, and delivery alert state.
    // Legacy registrations have unknown platform and stop receiving pushes until the phone re-registers;
    // backfill registration timestamp to migration time so pre-upgrade error/done entries are not pushed; legacy deliveries default to blocked.
    this.#addColumn("registrations", "platform", "TEXT NOT NULL DEFAULT 'unknown'");
    if (this.#addColumn("registrations", "registered_at", "INTEGER NOT NULL DEFAULT 0"))
      this.#db.prepare("UPDATE registrations SET registered_at = ?").run(Date.now());
    this.#addColumn("deliveries", "alert", "TEXT NOT NULL DEFAULT 'blocked'");
    // SIGO-80: timestamp when a delivered alert was replaced with "Handled elsewhere" after being handled elsewhere (replaced once per row).
    this.#addColumn("deliveries", "replaced_at", "INTEGER");
    // SIGO-81: route used for delivery (empty string for direct Expo, or gateway service origin); receipts are checked via the same route.
    this.#addColumn("deliveries", "via", "TEXT NOT NULL DEFAULT ''");
    // Device registrations synced to the gateway (not cascade-deleted on device revocation so we still know which gateway device to delete).
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS gateway_registrations (
        device TEXT PRIMARY KEY, service TEXT NOT NULL, token TEXT NOT NULL, platform TEXT NOT NULL
      );
    `);
    // SIGO-82: Live Activity display keys supplied by phones (cascade-deleted with registration), plus turns that reached done today
    // (stores opaque keys only, purged daily; row count gives "Done today").
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS live_activity_keys (
        device TEXT PRIMARY KEY REFERENCES registrations(device) ON DELETE CASCADE,
        installation TEXT NOT NULL, key TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS done_turns (
        day TEXT NOT NULL, turn TEXT NOT NULL, PRIMARY KEY (day, turn)
      );
    `);
    // SIGO-83: push credentials issued by the official gateway.
    this.#credentials = this.#gateway && new GatewayCredentials(this.#db, this.#gateway);
    // SIGO-93: "Done · Notify only when away". Legacy registrations lack this preference and default to enabled (1).
    this.#addColumn("registrations", "done_only_when_away", "INTEGER NOT NULL DEFAULT 1");
  }

  /** Adds the column if missing; returns whether a column was added. */
  #addColumn(table: string, column: string, definition: string): boolean {
    const columns = this.#db.prepare(`PRAGMA table_info(${table})`).all();
    if (columns.some(({ name }) => name === column)) return false;
    this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
  }

  register(device: string, registration: PushRegistrationForGatewayInput): void {
    this.#db
      .prepare(
        `
      INSERT INTO registrations (device, registration, key, token, platform, registered_at,
        done_only_when_away)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(device) DO UPDATE SET registration=excluded.registration, key=excluded.key,
        token=excluded.token, platform=excluded.platform,
        done_only_when_away=excluded.done_only_when_away,
        registered_at=CASE WHEN registered_at = 0 THEN excluded.registered_at ELSE registered_at END
    `,
      )
      .run(
        device,
        registration.registration,
        registration.encryptionKey,
        registration.token,
        registration.platform,
        Date.now(),
        (registration.doneOnlyWhenAway ?? true) ? 1 : 0,
      );
    if (registration.liveActivity)
      this.#db
        .prepare(
          `INSERT INTO live_activity_keys (device, installation, key) VALUES (?, ?, ?)
           ON CONFLICT(device) DO UPDATE SET installation=excluded.installation, key=excluded.key`,
        )
        .run(device, registration.liveActivity.installation, registration.liveActivity.displayKey);
    else this.#db.prepare("DELETE FROM live_activity_keys WHERE device = ?").run(device);
    this.#credentials?.remember(device, registration.registration, registration.gatewayCredential);
    this.#wake.abort();
  }

  revoke(device: string): void {
    this.#db.prepare("DELETE FROM registrations WHERE device = ?").run(device);
    this.#wake.abort();
  }

  /** Device trust changed (e.g., Access revoked a device): wake the push loop to sync gateway registrations. */
  sync(): void {
    this.#wake.abort();
  }

  /** Target to verify when opening a notification: request identity for blocked, or terminal for error and done; verified via {@link resolveAlert}. */
  open(device: string, deliveryId: string): InboxRequest | TerminalReference | undefined {
    const stored = this.#db
      .prepare("SELECT request FROM deliveries WHERE id = ? AND device = ?")
      .get(deliveryId, device);
    if (typeof stored?.request !== "string") return;
    const target: unknown = JSON.parse(stored.request);
    if (typeof target === "object" && target && "terminal" in target)
      return terminalReferenceSchema.parse(target.terminal);
    return inboxRequestSchema.parse(target);
  }

  recordRead(
    device: string,
    deliveryId: string,
    resolution: InboxResolution,
  ): {
    state: "unknown" | "pending" | "submitted" | "provider_accepted" | "failed" | "suppressed";
    readAt: number | null;
    handledAt: number | null;
  } {
    const now = Date.now();
    this.#db
      .prepare(
        `
      UPDATE deliveries
      SET read_at = COALESCE(read_at, ?),
        handled_at = CASE WHEN alert = 'blocked' THEN COALESCE(handled_at, ?) ELSE handled_at END
      WHERE id = ? AND device = ?
    `,
      )
      .run(now, resolution.status === "handled" ? now : null, deliveryId, device);
    return deliverySchema.parse(
      this.#db
        .prepare(
          "SELECT state, read_at AS readAt, handled_at AS handledAt FROM deliveries WHERE id = ? AND device = ?",
        )
        .get(deliveryId, device),
    );
  }

  /**
   * This device answered the request via Quick reply (including lock-screen actions): mark all alerts it received as read
   * so it will not receive "Handled elsewhere" when the request subsequently transitions to handled.
   */
  recordReplied(device: string, request: InboxRequest): void {
    const key = requestKey(request);
    const rows = this.#db
      .prepare(
        "SELECT id, request FROM deliveries WHERE device = ? AND alert = 'blocked' AND read_at IS NULL",
      )
      .all(device);
    const update = this.#db.prepare("UPDATE deliveries SET read_at = ? WHERE id = ?");
    const now = Date.now();
    for (const { id, request: stored } of rows) {
      if (typeof id !== "string" || typeof stored !== "string") continue;
      if (requestKey(inboxRequestSchema.parse(JSON.parse(stored))) === key) update.run(now, id);
    }
  }

  /**
   * Push loop: runs a pass on every projection update and new device registration to push verifiable Needs you, Error, and Done alerts;
   * never polls core. Wakes to check receipts according to Expo's due timestamps.
   */
  async run(
    source: InboxSource,
    trustedDeviceIds: () => readonly string[],
    context: PushContext,
    signal: AbortSignal,
  ): Promise<void> {
    // If the previous process exited before receiving Expo's receipt, delivery outcome is unknown; preserve deduplication record.
    this.#db.prepare("UPDATE deliveries SET state = 'unknown' WHERE state = 'pending'").run();
    // Synchronously capture the known-state baseline for initial and subsequent snapshot/missed recoveries, plus live event-confirmed new entries,
    // preventing same-tick trailing events from re-sending historical alerts or an interleaving snapshot before async send from swallowing live alerts.
    this.#syncProjectionBaseline(source.current());
    const unsubscribe = source.subscribe(() => {
      this.#syncProjectionBaseline(source.current());
      this.#wake.abort();
    });
    const unsubscribeBots = context.bots?.subscribe(() => {
      this.#wake.abort();
    });
    try {
      while (!signal.aborted) {
        const wake = (this.#wake = new AbortController()).signal;
        let more = false;
        try {
          more = await this.#pass(source, trustedDeviceIds, context, signal);
        } catch {
          // Push provider temporarily unavailable; retry on next projection update or receipt due time.
        }
        if (!more && !signal.aborted) await this.#sleep(signal, wake);
      }
    } finally {
      unsubscribeBots?.();
      unsubscribe();
      await this.#retireLiveActivity();
    }
  }

  async #pass(
    source: InboxSource,
    trustedDeviceIds: () => readonly string[],
    context: PushContext,
    signal: AbortSignal,
  ): Promise<boolean> {
    const trusted = new Set(trustedDeviceIds());
    const devices = this.#db.prepare("SELECT device FROM registrations").all();
    for (const { device } of devices) {
      if (typeof device === "string" && !trusted.has(device))
        this.#db.prepare("DELETE FROM registrations WHERE device = ?").run(device);
    }
    await this.#syncGateway(trusted, signal);
    await this.#credentials?.sync((device) => {
      if (!trusted.has(device)) return;
      const row = this.#db
        .prepare("SELECT registration FROM registrations WHERE device = ? AND token <> ''")
        .get(device);
      return typeof row?.registration === "string" ? row.registration : undefined;
    }, signal);
    await this.#reportLiveActivity(source, trusted, context.bots, signal).catch(() => {
      // Gateway temporarily unavailable: retry on next pass.
      this.#liveActivity = undefined;
    });
    if (!devices.some(({ device }) => typeof device === "string" && trusted.has(device)))
      return false;
    await this.#checkReceipts(signal);
    const projected = source.current();
    let botMore = false;
    if (context.bots) {
      await this.#withdrawHandledBots(context.bots, trustedDeviceIds, signal);
      botMore = await this.#sendPendingBots(context.bots, trustedDeviceIds, signal);
    }
    if (!projected) return botMore;
    this.#syncProjectionBaseline(projected);
    this.#recordHandled((request) => projected.resolve(request));
    await this.#withdrawHandled(
      projected.inbox.entries,
      (request) => projected.resolve(request),
      trustedDeviceIds,
      signal,
    );
    const terminalMore = await this.#sendPending(
      projected.inbox.entries,
      trustedDeviceIds,
      context,
      signal,
    );
    return botMore || terminalMore;
  }

  /** Sleep until woken or until the earliest pending receipt check is due. */
  #sleep(signal: AbortSignal, wake: AbortSignal): Promise<void> {
    const due = this.#db
      .prepare(
        "SELECT MIN(receipt_due) AS due FROM deliveries WHERE state = 'submitted' AND sent_at > ?",
      )
      .get(Date.now() - PUSH_TTL_SECONDS * 1000);
    const receipt = typeof due?.due === "number" ? due.due : undefined;
    // Live Activity: reset "Done today" across midnight and re-report on heartbeat.
    const heartbeats = [
      this.#liveActivity && this.#liveActivity.at + LIVE_ACTIVITY_HEARTBEAT_MS,
      this.#credentials?.nextHeartbeat(),
    ].filter((at) => at !== undefined);
    const liveActivity = heartbeats.length
      ? Math.min(...heartbeats, nextMidnight(Date.now()))
      : undefined;
    const at =
      receipt === undefined
        ? liveActivity
        : liveActivity === undefined
          ? receipt
          : Math.min(receipt, liveActivity);
    return new Promise<void>((resolve) => {
      const timer =
        at === undefined
          ? undefined
          : setTimeout(done, Math.max(at - Date.now(), RECEIPT_MIN_WAIT_MS));
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        wake.removeEventListener("abort", done);
        resolve();
      }
      if (signal.aborted || wake.aborted) return done();
      signal.addEventListener("abort", done, { once: true });
      wake.addEventListener("abort", done, { once: true });
    });
  }

  /**
   * Reports this computer's current Live Activity counts to the gateway: Needs you (excluding snoozed), In progress, and Done today, omitting muted terminals;
   * the top Needs you entry is sealed individually for each phone with a registered display key. Re-reports only on heartbeat when unchanged.
   */
  async #reportLiveActivity(
    source: InboxSource,
    trusted: ReadonlySet<string>,
    botSource: BotPushSource | undefined,
    signal: AbortSignal,
  ) {
    const gateway = this.#gateway;
    const service = gateway?.service();
    const projected = source.current();
    if (!gateway || !projected) return;
    const now = Date.now();
    const entries = projected.inbox.entries.filter(({ mark }) => !mark.muted);
    const today = localDay(now);
    this.#db.prepare("DELETE FROM done_turns WHERE day <> ?").run(today);
    const done = this.#db.prepare("INSERT OR IGNORE INTO done_turns (day, turn) VALUES (?, ?)");
    for (const entry of entries)
      if (entry.state === "done")
        done.run(
          today,
          createHash("sha256")
            .update(JSON.stringify([...referenceKey(entry.reference), entry.createdAt, entry.turn]))
            .digest("base64url")
            .slice(0, 22),
        );
    const doneToday = this.#db
      .prepare("SELECT COUNT(*) AS count FROM done_turns WHERE day = ?")
      .get(today)?.count;
    const waiting = entries
      .filter(({ group, mark }) => group === "attention" && mark.snoozedUntil === null)
      .toSorted(compareInboxEntries);
    const botLive = botSource?.liveActivity();
    const botRunning = botLive?.running ?? 0;
    const botWaiting = botLive?.waiting ?? 0;
    const hasBots = botRunning > 0 || botWaiting > 0;
    const counts = {
      waiting: Math.min(waiting.length + botWaiting, 9999),
      working: Math.min(
        entries.filter(({ group }) => group === "active").length + botRunning,
        9999,
      ),
      doneToday: Math.min(typeof doneToday === "number" ? doneToday : 0, 9999),
    };
    const first = waiting[0];
    const baseFront: LiveActivityFront | undefined = first
      ? {
          title: first.title,
          message: first.message,
          ...(hasBots && { bots: { running: botRunning, waiting: botWaiting } }),
        }
      : hasBots
        ? {
            title: botLive?.frontTitle ?? "Bots",
            message: botLive?.frontMessage ?? formatBotLiveActivityText(botRunning, botWaiting),
            bots: { running: botRunning, waiting: botWaiting },
          }
        : undefined;
    const front = baseFront && fitLiveActivityFront(baseFront);
    const frontSince = first?.since ?? botLive?.frontSince ?? (hasBots ? now : 0);
    const keys = this.#db
      .prepare(
        `SELECT k.device, k.installation, k.key, r.registration FROM live_activity_keys k
         JOIN registrations r ON r.device = k.device ORDER BY k.device`,
      )
      .all()
      .map((row) =>
        z
          .object({
            device: z.string(),
            installation: z.uuid(),
            key: z.string(),
            registration: z.string(),
          })
          .parse(row),
      )
      .filter(({ device }) => trusted.has(device))
      .slice(0, MAX_LIVE_ACTIVITY_INSTALLATIONS);
    const report = (only?: string): LiveActivityReport => ({
      counts,
      front: front
        ? {
            since: frontSince,
            sealed: Object.fromEntries(
              keys
                .filter(({ installation }) => only === undefined || installation === only)
                .map(({ installation, key }) => [
                  installation,
                  sealWith(key, liveActivityAssociatedData(installation), JSON.stringify(front)),
                ]),
            ),
          }
        : null,
    });
    // Report once per credentialed phone, carrying only its own ciphertext (SIGO-83).
    await this.#credentials?.reportLiveActivity(
      keys,
      report,
      JSON.stringify([counts, frontSince, front]),
      signal,
    );
    if (!service) return;
    const signature = JSON.stringify([counts, frontSince, front, keys]);
    const reported = this.#liveActivity;
    if (
      reported?.service === service.origin &&
      reported.signature === signature &&
      now - reported.at < LIVE_ACTIVITY_HEARTBEAT_MS
    )
      return;
    const reply = await gateway.request(
      service,
      "PUT",
      pushGatewayPath(gateway.environmentId, "live-activity"),
      report(),
      signal,
    );
    this.#liveActivity =
      reply.kind === "ok" ? { service: service.origin, signature, at: now } : undefined;
  }

  /** When the push loop stops (Host daemon exits), remove this computer's counts from the gateway. Best-effort; expired entries are ignored by the gateway anyway. */
  async #retireLiveActivity() {
    await this.#credentials?.retireLiveActivity();
    const gateway = this.#gateway;
    const reported = this.#liveActivity;
    if (!gateway || !reported) return;
    this.#liveActivity = undefined;
    await gateway
      .request(
        new URL(reported.service),
        "DELETE",
        pushGatewayPath(gateway.environmentId, "live-activity"),
        undefined,
        AbortSignal.timeout(2000),
      )
      .catch(() => undefined);
  }

  #recordHandled(resolve: (request: InboxRequest) => InboxResolution) {
    const rows = this.#db
      .prepare(
        `
      SELECT id, request FROM deliveries WHERE alert = 'blocked' AND handled_at IS NULL AND sent_at > ?
    `,
      )
      .all(Date.now() - PUSH_TTL_SECONDS * 1000);
    const update = this.#db.prepare("UPDATE deliveries SET handled_at = ? WHERE id = ?");
    const now = Date.now();
    for (const { id, request } of rows) {
      if (typeof id !== "string" || typeof request !== "string") continue;
      if (resolve(inboxRequestSchema.parse(JSON.parse(request))).status === "handled")
        update.run(now, id);
    }
  }

  /**
   * Withdrawal: when a request has been handled elsewhere (or superseded, or the terminal finished), replace unread alerts on each device
   * with "Handled elsewhere" using the same collapse key. Best-effort once; reconciliation on app open and verification on tap
   * remain the guarantee. Skipped if core is temporarily unavailable or verification cannot run.
   */
  async #withdrawHandled(
    entries: TerminalInbox["entries"],
    resolve: (request: InboxRequest) => InboxResolution,
    trustedDeviceIds: () => readonly string[],
    signal: AbortSignal,
  ) {
    const trusted = new Set(trustedDeviceIds());
    const rows = this.#db
      .prepare(
        `SELECT d.id, d.device, d.request, r.registration, r.key AS encryptionKey, r.token,
           r.platform, r.registered_at AS registeredAt, r.done_only_when_away AS doneOnlyWhenAway
         FROM deliveries d JOIN registrations r ON r.device = d.device
         WHERE d.alert = 'blocked' AND d.read_at IS NULL
           AND d.replaced_at IS NULL AND d.state IN ('submitted', 'provider_accepted', 'unknown')
           AND d.sent_at > ? AND r.token <> '' AND r.platform IN ('ios', 'android')`,
      )
      .all(Date.now() - PUSH_TTL_SECONDS * 1000);
    if (!rows.length) return;
    const replaced = this.#db.prepare("UPDATE deliveries SET replaced_at = ? WHERE id = ?");
    const badges = this.#badges(entries);
    /** Original alert and snooze re-push share a collapse key: send at most one replacement per request per device. */
    const sent = new Set<string>();
    const sending: Promise<void>[] = [];
    for (const row of rows) {
      signal.throwIfAborted();
      const { id, request: stored } = row;
      if (typeof id !== "string" || typeof stored !== "string") continue;
      const request = inboxRequestSchema.parse(JSON.parse(stored));
      if (!WITHDRAWN.has(resolve(request).status)) continue;
      replaced.run(Date.now(), id);
      const recipient = recipientSchema.parse(row);
      if (!trusted.has(recipient.device)) continue;
      const collapse = collapseOf(request);
      if (sent.has(`${recipient.device}\n${collapse}`)) continue;
      sent.add(`${recipient.device}\n${collapse}`);
      const terminal = entries.find(({ reference }) => sameReference(reference, request.reference));
      const content: PushContent = fitPushContent({
        deliveryId: id,
        state: "handled",
        title: terminal?.title ?? PUSH_PLACEHOLDER.title,
        message: null,
        tail: [],
        thread: threadOf(request.reference),
        request,
        collapse,
      });
      // Gateway forwarding records deduplicate by forward id; withdrawal is a separate forward from the original alert, so use a new id.
      sending.push(
        this.#deliver(
          recipient,
          pushMessage(recipient, seal(recipient, content), content, badges(recipient.device)),
          randomUUID(),
          signal,
        ).then(
          () => undefined,
          () => undefined,
        ),
      );
    }
    await Promise.all(sending);
  }

  async #sendPending(
    entries: TerminalInbox["entries"],
    trustedDeviceIds: () => readonly string[],
    context: PushContext,
    signal: AbortSignal,
  ): Promise<boolean> {
    const trusted = new Set(trustedDeviceIds());
    const recipients = this.#db
      .prepare(
        `SELECT device, registration, key AS encryptionKey, token, platform, registered_at AS registeredAt,
           done_only_when_away AS doneOnlyWhenAway
         FROM registrations WHERE token <> '' AND platform IN ('ios', 'android')`,
      )
      .all()
      .map((row) => recipientSchema.parse(row))
      .filter(({ device }) => trusted.has(device));
    const reserve = this.#db.prepare(`
      INSERT OR IGNORE INTO deliveries (id, device, request_key, request, state, sent_to, sent_at, alert, read_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const sending: Promise<void>[] = [];
    const badges = this.#badges(entries);
    for (const entry of entries) {
      for (const alert of alertsOf(entry)) {
        signal.throwIfAborted();
        if (this.#snapshotBaseline.has(alert.key)) continue;
        // A device is actively viewing this terminal in the foreground: record for deduplication and mark as read without pushing; new alerts afterwards push normally.
        const viewing = context.viewing(entry.reference);
        // While someone is at the computer, devices registered with "Notify only when away" do not receive Done alerts: also record for deduplication without re-pushing on later departure.
        const present = alert.state === "done" && !context.away();
        const now = Date.now();
        const due: { recipient: Recipient; id: string }[] = [];
        for (const recipient of recipients) {
          // Only alert for error and done events that occurred after registration, avoiding a flood of old results on first registration.
          if (alert.state !== "blocked" && (entry.since ?? 0) < recipient.registeredAt) continue;
          const quiet = viewing || (present && recipient.doneOnlyWhenAway);
          const id = randomUUID();
          const reserved = reserve.run(
            id,
            recipient.device,
            alert.key,
            JSON.stringify(alert.target),
            quiet ? "suppressed" : "pending",
            recipient.token,
            now,
            alert.state,
            viewing ? now : null,
          ).changes;
          if (reserved && !quiet) due.push({ recipient, id });
        }
        // Once persisted to the deliveries deduplication table, release the live confirmation flag and hand over to persistent deduplication.
        if (recipients.length > 0) {
          this.#confirmedEventKeys.delete(alert.key);
        }
        if (!due.length) continue;
        const tail = await context.tail(entry.reference, TAIL_LINES, signal).catch(() => []);
        for (const { recipient, id } of due) {
          const request = "createdAt" in alert.target ? alert.target : null;
          const content = fitPushContent({
            deliveryId: id,
            state: alert.state,
            title: entry.title,
            message: entry.message,
            tail,
            thread: threadOf(entry.reference),
            request,
            collapse: request && collapseOf(request),
          });
          sending.push(this.#send(recipient, id, content, badges, signal));
        }
        if (sending.length >= 20) {
          await Promise.all(sending);
          return true;
        }
      }
    }
    await Promise.all(sending);
    return false;
  }

  /** Replace unread Bot DecisionCard notifications with "Handled elsewhere" once settled. */
  async #withdrawHandledBots(
    botSource: BotPushSource,
    trustedDeviceIds: () => readonly string[],
    signal: AbortSignal,
  ): Promise<void> {
    const trusted = new Set(trustedDeviceIds());
    const activeKeys = new Set(
      botSource
        .listAlerts()
        .filter((alert) => !alert.resolved)
        .map((alert) => alert.key),
    );
    const rows = this.#db
      .prepare(
        `SELECT d.id, d.device, d.request_key AS requestKey, d.request, r.registration,
           r.key AS encryptionKey, r.token, r.platform, r.registered_at AS registeredAt,
           r.done_only_when_away AS doneOnlyWhenAway
         FROM deliveries d JOIN registrations r ON r.device = d.device
         WHERE d.alert LIKE 'bot:%' AND d.read_at IS NULL
           AND d.replaced_at IS NULL AND d.state IN ('submitted', 'provider_accepted', 'unknown')
           AND d.sent_at > ? AND r.token <> '' AND r.platform IN ('ios', 'android')`,
      )
      .all(Date.now() - PUSH_TTL_SECONDS * 1000);
    if (!rows.length) return;
    const replaced = this.#db.prepare(
      "UPDATE deliveries SET replaced_at = ?, handled_at = ? WHERE id = ?",
    );
    const sending: Promise<void>[] = [];
    const badgeCount = activeKeys.size;
    for (const row of rows) {
      signal.throwIfAborted();
      const { id, requestKey: alertKey, request: stored } = row;
      if (typeof id !== "string" || typeof alertKey !== "string" || typeof stored !== "string")
        continue;
      if (activeKeys.has(alertKey)) continue;
      const now = Date.now();
      replaced.run(now, now, id);
      const recipient = recipientSchema.parse(row);
      if (!trusted.has(recipient.device)) continue;
      const parsedTarget = botPushTargetSchema.safeParse(JSON.parse(stored));
      if (!parsedTarget.success) continue;
      const botTarget: BotPushTarget = parsedTarget.data;
      const content: PushContent = fitPushContent({
        deliveryId: id,
        state: "handled",
        title: botTarget.botName,
        message: null,
        tail: [],
        thread: botThreadOf(botTarget.environmentId, botTarget.botId),
        request: null,
        collapse: botCollapseOf(alertKey),
        bot: botTarget,
      });
      sending.push(
        this.#deliver(
          recipient,
          pushMessage(recipient, seal(recipient, content), content, badgeCount),
          randomUUID(),
          signal,
        ).then(
          () => undefined,
          () => undefined,
        ),
      );
    }
    await Promise.all(sending);
  }

  /** Deliver E2E encrypted Bot alerts across guardrail, delivery, error, and question categories. */
  async #sendPendingBots(
    botSource: BotPushSource,
    trustedDeviceIds: () => readonly string[],
    signal: AbortSignal,
  ): Promise<boolean> {
    const trusted = new Set(trustedDeviceIds());
    const recipients = this.#db
      .prepare(
        `SELECT device, registration, key AS encryptionKey, token, platform, registered_at AS registeredAt,
           done_only_when_away AS doneOnlyWhenAway
         FROM registrations WHERE token <> '' AND platform IN ('ios', 'android')`,
      )
      .all()
      .map((row) => recipientSchema.parse(row))
      .filter(({ device }) => trusted.has(device));
    if (!recipients.length) return false;
    const activeAlerts = botSource.listAlerts().filter((alert) => !alert.resolved);
    if (!activeAlerts.length) return false;
    const reserve = this.#db.prepare(`
      INSERT OR IGNORE INTO deliveries (id, device, request_key, request, state, sent_to, sent_at, alert, read_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const sending: Promise<void>[] = [];
    const badgeCount = activeAlerts.length;
    const badges = () => badgeCount;
    for (const alert of activeAlerts) {
      signal.throwIfAborted();
      const target: BotPushTarget = {
        environmentId: alert.environmentId,
        botId: alert.botId,
        botName: alert.botName,
        cardId: alert.cardId,
        cardVersion: alert.cardVersion,
        ...(alert.taskId !== undefined && { taskId: alert.taskId }),
        ...(alert.taskNumber !== undefined && { taskNumber: alert.taskNumber }),
        category: alert.category,
        ...(alert.category === "question" &&
          alert.options &&
          alert.options.length > 0 && { options: alert.options.slice(0, 3) }),
      };
      const now = Date.now();
      for (const recipient of recipients) {
        const id = randomUUID();
        const reserved = reserve.run(
          id,
          recipient.device,
          alert.key,
          JSON.stringify(target),
          "pending",
          recipient.token,
          now,
          `bot:${alert.category}`,
          null,
        ).changes;
        if (!reserved) continue;
        const content: PushContent = fitPushContent({
          deliveryId: id,
          state: alert.category === "error" ? "error" : "blocked",
          title: alert.title,
          message: alert.message,
          tail: alert.tail ? [...alert.tail] : [],
          thread: botThreadOf(alert.environmentId, alert.botId),
          request: null,
          collapse: botCollapseOf(alert.key),
          bot: target,
        });
        sending.push(this.#send(recipient, id, content, badges, signal));
      }
      if (sending.length >= 20) {
        await Promise.all(sending);
        return true;
      }
    }
    await Promise.all(sending);
    return false;
  }

  /**
   * Badge count per device: requests still in Needs you, not marked read/muted/snoozed by the environment, that were pushed to this device and remain unread.
   * Foreground-suppressed alerts are excluded; computed at send time (after delivery rows are persisted) since counts reflect delivered alerts.
   */
  #badges(entries: TerminalInbox["entries"]): (device: string) => number {
    const keys = new Map<string, string[]>();
    for (const entry of entries) {
      const { mark } = entry;
      if (entry.state !== "blocked" || mark.read || mark.muted || mark.snoozedUntil !== null)
        continue;
      const alert = baseAlert(entry);
      if (!alert) continue;
      const own = [alert.key];
      if (mark.remindedAt !== null) own.push(reminderKey(alert.key, mark.remindedAt));
      keys.set(alert.key, own);
    }
    const unread = this.#db.prepare(
      `SELECT request_key AS key FROM deliveries
       WHERE device = ? AND alert = 'blocked' AND state <> 'suppressed'
         AND read_at IS NULL AND handled_at IS NULL AND sent_at > ?`,
    );
    return (device) => {
      const delivered = new Set(
        unread
          .all(device, Date.now() - PUSH_TTL_SECONDS * 1000)
          .map(({ key }) => (typeof key === "string" ? key : "")),
      );
      return [...keys.values()].filter((own) => own.some((key) => delivered.has(key))).length;
    };
  }

  async #send(
    recipient: Recipient,
    id: string,
    content: PushContent,
    badges: (device: string) => number,
    signal: AbortSignal,
  ) {
    const update = this.#db.prepare(
      "UPDATE deliveries SET state = ?, ticket = ?, receipt_due = ?, via = ? WHERE id = ?",
    );
    try {
      const message = pushMessage(
        recipient,
        seal(recipient, content),
        content,
        badges(recipient.device),
      );
      const sent = await this.#deliver(recipient, message, id, signal);
      const { data: ticket } = z.object({ data: ticketSchema }).parse(sent.body);
      if (ticket.status === "ok" && ticket.id)
        update.run("submitted", ticket.id, Date.now(), sent.via, id);
      else {
        update.run("failed", null, null, sent.via, id);
        if (ticket.details?.error === "DeviceNotRegistered")
          this.#removeToken(recipient.device, recipient.token);
      }
    } catch {
      update.run("unknown", null, null, "", id);
    }
  }

  async #checkReceipts(signal: AbortSignal) {
    const now = Date.now();
    const deliveries = this.#db
      .prepare(
        `
      SELECT id, device, ticket, sent_to AS token, via
      FROM deliveries
      WHERE state = 'submitted' AND sent_at > ? AND receipt_due <= ?
      ORDER BY receipt_due LIMIT 1000
    `,
      )
      .all(now - PUSH_TTL_SECONDS * 1000, now)
      .map((row) => receiptRequestSchema.parse(row));
    if (!deliveries.length) return;
    const postpone = this.#db.prepare("UPDATE deliveries SET receipt_due = ? WHERE id = ?");
    for (const { id } of deliveries) postpone.run(now + RECEIPT_RETRY_MS, id);
    // Check receipts along the exact route used for delivery: direct queries Expo, gateway queries the same gateway; give up on expiry if the service changed.
    // Credentialed routes are further grouped by device so each device checks with its own credential.
    const routes = new Map<string, typeof deliveries>();
    for (const delivery of deliveries) {
      const key = delivery.via.startsWith(CREDENTIAL_VIA_PREFIX)
        ? `${delivery.via}\n${delivery.device}`
        : delivery.via;
      routes.set(key, [...(routes.get(key) ?? []), delivery]);
    }
    const update = this.#db.prepare("UPDATE deliveries SET state = ? WHERE id = ?");
    for (const [via, group] of routes) {
      try {
        const ids = group.map(({ ticket }) => ticket);
        const body = via.startsWith(CREDENTIAL_VIA_PREFIX)
          ? await this.#credentialReceipts(via, group[0]?.device, ids, signal)
          : via
            ? await this.#gatewayReceipts(via, ids, signal)
            : await this.#expo("getReceipts", { ids }, signal);
        if (body === undefined) continue;
        const { data } = z.object({ data: z.record(z.string(), ticketSchema) }).parse(body);
        for (const { id, device, ticket, token } of group) {
          const receipt = data[ticket];
          if (!receipt) continue;
          update.run(receipt.status === "ok" ? "provider_accepted" : "failed", id);
          if (receipt.details?.error === "DeviceNotRegistered") this.#removeToken(device, token);
        }
      } catch {
        // Receipt checks are safe to retry.
      }
    }
  }

  /** Check credentialed receipts using the device's current credential (works even after credential rotation for forwards under the same registration). */
  async #credentialReceipts(
    via: string,
    device: string | undefined,
    ids: string[],
    signal: AbortSignal,
  ) {
    const registration = this.#db
      .prepare("SELECT registration FROM registrations WHERE device = ?")
      .get(device ?? "")?.registration;
    const route =
      typeof registration === "string" && device
        ? this.#credentials?.route(device, registration)
        : undefined;
    if (!route || `${CREDENTIAL_VIA_PREFIX}${route.gateway.origin}` !== via.split("\n")[0]) return;
    const reply = await this.#credentials?.receipts(route, ids, signal);
    if (reply?.kind !== "ok") throw new Error("Push gateway receipts failed.");
    return reply.body;
  }

  async #gatewayReceipts(via: string, ids: string[], signal: AbortSignal) {
    const service = this.#gateway?.service();
    if (!this.#gateway || service?.origin !== via) return;
    const reply = await this.#gateway.request(
      service,
      "POST",
      pushGatewayPath(this.#gateway.environmentId, "receipts"),
      { ids },
      signal,
    );
    if (reply.kind !== "ok") throw new Error("Push gateway receipts failed.");
    return reply.body;
  }

  /**
   * Sync device registrations to the gateway: PUT trusted devices with tokens to the currently linked service;
   * DELETE revoked devices, invalidated tokens, or registrations on other services from their original service. Network failures retry on the next pass.
   */
  async #syncGateway(trusted: ReadonlySet<string>, signal: AbortSignal) {
    const gateway = this.#gateway;
    if (!gateway) return;
    const service = gateway.service();
    const desired = new Map(
      this.#db
        .prepare(
          `SELECT device, token, platform FROM registrations
           WHERE token <> '' AND platform IN ('ios', 'android')`,
        )
        .all()
        .map((row) =>
          z
            .object({ device: z.string(), token: z.string(), platform: z.enum(["ios", "android"]) })
            .parse(row),
        )
        .filter(({ device }) => trusted.has(device))
        .map((row) => [row.device, row] as const),
    );
    const synced = this.#db
      .prepare("SELECT device, service, token, platform FROM gateway_registrations")
      .all()
      .map((row) => gatewayRowSchema.parse(row));
    const forget = this.#db.prepare("DELETE FROM gateway_registrations WHERE device = ?");
    const current = new Set<string>();
    for (const row of synced) {
      const wanted = desired.get(row.device);
      if (wanted && row.service === service?.origin) {
        if (wanted.token === row.token && wanted.platform === row.platform) current.add(row.device);
        continue;
      }
      const reply = await gateway
        .request(
          new URL(row.service),
          "DELETE",
          pushGatewayPath(gateway.environmentId, "registrations", row.device),
          undefined,
          signal,
        )
        .catch(() => undefined);
      // 401: environment is no longer under that service's account; gateway removed the registration along with EnvironmentLink.
      if (reply && (reply.kind !== "error" || reply.status === 401)) forget.run(row.device);
    }
    if (!service) return;
    const remember = this.#db.prepare(`
      INSERT INTO gateway_registrations (device, service, token, platform) VALUES (?, ?, ?, ?)
      ON CONFLICT(device) DO UPDATE SET service=excluded.service, token=excluded.token,
        platform=excluded.platform
    `);
    for (const [device, { token, platform }] of desired) {
      if (current.has(device)) continue;
      const reply = await gateway
        .request(
          service,
          "PUT",
          pushGatewayPath(gateway.environmentId, "registrations", device),
          { token, platform },
          signal,
        )
        .catch(() => undefined);
      if (reply?.kind === "ok") remember.run(device, service.origin, token, platform);
      if (reply?.kind === "unsupported") return;
    }
  }

  /**
   * Sends one Expo Push message: routes through the gateway if the device is registered there (same service and token),
   * otherwise sends directly to Expo. Returns Expo's response body and the actual route used.
   */
  async #deliver(
    recipient: Recipient,
    message: { to: string },
    forwardId: string,
    signal: AbortSignal,
  ): Promise<{ body: unknown; via: string }> {
    const { to: _to, ...sealed } = message;
    // Official app signed in to a self-hosted service attached a credential: route via official gateway; fall back to standard path if revoked or legacy gateway.
    const route = this.#credentials?.route(recipient.device, recipient.registration);
    if (route) {
      const reply = await this.#credentials?.send(route, forwardId, sealed, signal);
      if (reply?.kind === "ok")
        return { body: reply.body, via: `${CREDENTIAL_VIA_PREFIX}${route.gateway.origin}` };
      if (reply?.kind === "error" && reply.error !== "invalid_credential")
        throw new Error("Push gateway request failed.");
    }
    const gateway = this.#gateway;
    const service = gateway?.service();
    const synced =
      service &&
      this.#db
        .prepare(
          "SELECT 1 FROM gateway_registrations WHERE device = ? AND service = ? AND token = ?",
        )
        .get(recipient.device, service.origin, recipient.token);
    if (gateway && service && synced) {
      const reply = await gateway.request(
        service,
        "POST",
        pushGatewayPath(gateway.environmentId, "send"),
        { id: forwardId, device: recipient.device, message: sealed },
        signal,
      );
      if (reply.kind === "ok") return { body: reply.body, via: service.origin };
      if (reply.kind === "error") {
        // Gateway lost this device's registration: re-sync on the next pass.
        if (reply.error === "device_not_registered") {
          this.#db
            .prepare("DELETE FROM gateway_registrations WHERE device = ?")
            .run(recipient.device);
          this.#wake.abort();
        }
        throw new Error("Push gateway request failed.");
      }
    }
    return { body: await this.#expo("send", message, signal), via: "" };
  }

  #removeToken(device: string, token: string) {
    // Preserve historical receipts while stopping an invalidated token from receiving new alerts.
    this.#db
      .prepare("UPDATE registrations SET token = '' WHERE device = ? AND token = ?")
      .run(device, token);
  }

  async #expo(path: "send" | "getReceipts", body: object, signal: AbortSignal): Promise<unknown> {
    const response = await fetch(new URL(`/--/api/v2/push/${path}`, this.#provider), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.#accessToken ? { Authorization: `Bearer ${this.#accessToken}` } : {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Expo Push request failed.");
    }
    return response.json();
  }

  #syncProjectionBaseline(
    projected:
      | {
          inbox: TerminalInbox;
          origin?: InboxProjectionOrigin;
        }
      | undefined,
  ): void {
    if (!projected) return;
    const activeBaseKeys = new Set<string>();
    for (const entry of projected.inbox.entries) {
      const alert = baseAlert(entry);
      if (alert) activeBaseKeys.add(alert.key);
    }
    // Prune stale baseline entries and confirmation flags for disappeared entries so the sets do not grow unboundedly or swallow future changes with the same key.
    for (const key of this.#snapshotBaseline) {
      if (!activeBaseKeys.has(key)) this.#snapshotBaseline.delete(key);
    }
    for (const key of this.#confirmedEventKeys) {
      if (!activeBaseKeys.has(key)) this.#confirmedEventKeys.delete(key);
    }

    if (projected.origin === "event") {
      for (const key of activeBaseKeys) {
        if (!this.#snapshotBaseline.has(key)) {
          this.#confirmedEventKeys.add(key);
        }
      }
      return;
    }
    if (projected.origin === "snapshot" || projected.origin === "missed") {
      for (const key of activeBaseKeys) {
        // New alerts confirmed by live events and not yet sent must never be overwritten into the baseline by an interleaving snapshot/missed recovery.
        if (this.#confirmedEventKeys.has(key)) continue;
        this.#snapshotBaseline.add(key);
      }
    }
  }

  close(): void {
    this.#db.close();
  }
}
