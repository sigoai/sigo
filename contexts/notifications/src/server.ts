import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  inboxRequestSchema,
  terminalReferenceSchema,
  type InboxRequest,
  type InboxResolution,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";

import { deliverySchema, type PushRegistrationForGatewayInput } from "./contract.ts";
import { GatewayCredentials } from "./gateway-credentials.ts";
import type { InboxProjectionOrigin, InboxSource } from "./inbox-marks.ts";
import { PushGatewayClient } from "./push-gateway-client.ts";
import { pruneUntrustedRegistrations, writePushRegistration } from "./push-registration-writer.ts";
import { badgeCounter, sendPending, withdrawHandled } from "./server-alert-delivery.ts";
import { sendPendingBots, withdrawHandledBots } from "./server-bot-delivery.ts";
import { LiveActivityReporter } from "./server-live-activity.ts";
import { PushTransport } from "./server-transport.ts";
import {
  PUSH_TTL_SECONDS,
  RECEIPT_MIN_WAIT_MS,
  baseAlert,
  nextMidnight,
  requestKey,
  resolveAlert,
  type NotificationsOptions,
  type PushContext,
} from "./server-types.ts";

export {
  InboxMarks,
  SNOOZE_MS,
  type InboxMarksOptions,
  type InboxProjectionOrigin,
  type InboxSource,
} from "./inbox-marks.ts";
export { pruneUntrustedRegistrations, writePushRegistration } from "./push-registration-writer.ts";
export {
  PUSH_REGISTRATION_CASCADE,
  fitLiveActivityFront,
  fitPushContent,
  pushMessage,
  resolveAlert,
} from "./server-types.ts";
export type { PushGatewayConfig } from "./push-gateway-client.ts";
export type {
  BotLiveActivitySummary,
  BotPushAlert,
  BotPushSource,
  NotificationsOptions,
  PushContext,
} from "./server-types.ts";

export class Notifications {
  readonly #db: DatabaseSync;
  readonly #provider: URL;
  readonly #accessToken: string | undefined;
  readonly #gateway: PushGatewayClient | undefined;
  readonly #transport: PushTransport;
  readonly #liveActivity: LiveActivityReporter;
  /** Official gateway credentials attached by phones signed in to a self-hosted service; unused when calling Expo directly. */
  readonly #credentials: GatewayCredentials | undefined;
  readonly #accessPrunesRegistrations: boolean;
  /** Wakes the push loop on projection changes, new registrations, device revocations, or pending deliveries. */
  #wake = new AbortController();
  /** Baseline of known historical states synced via initial/reconnect/missed snapshots: never re-sent as new alerts (SIGO-261). */
  readonly #snapshotBaseline = new Set<string>();
  /** Keys of new entries confirmed via live `origin === "event"` updates, preventing an interleaving snapshot before async send from swallowing them into the baseline. */
  readonly #confirmedEventKeys = new Set<string>();

  constructor(directory: string, options: NotificationsOptions = {}) {
    this.#accessToken = options.expoAccessToken;
    this.#accessPrunesRegistrations = options.accessPrunesRegistrations ?? false;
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
    this.#liveActivity = new LiveActivityReporter({
      db: this.#db,
      gateway: this.#gateway,
      credentials: this.#credentials,
    });
    this.#transport = new PushTransport({
      db: this.#db,
      gateway: this.#gateway,
      credentials: this.#credentials,
      provider: this.#provider,
      accessToken: this.#accessToken,
      onWake: () => this.#wake.abort(),
    });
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
    writePushRegistration(this.#db, "main", device, registration, this.#credentials !== undefined);
    this.sync();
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
      await this.#liveActivity.retire();
    }
  }

  async #pass(
    source: InboxSource,
    trustedDeviceIds: () => readonly string[],
    context: PushContext,
    signal: AbortSignal,
  ): Promise<boolean> {
    const trusted = new Set(trustedDeviceIds());
    if (!this.#accessPrunesRegistrations) pruneUntrustedRegistrations(this.#db, "main", trusted);
    await this.#transport.syncGateway(trusted, signal);
    await this.#credentials?.sync((device) => {
      if (!trusted.has(device)) return;
      const row = this.#db
        .prepare("SELECT registration FROM registrations WHERE device = ? AND token <> ''")
        .get(device);
      return typeof row?.registration === "string" ? row.registration : undefined;
    }, signal);
    await this.#liveActivity.report(source, trusted, context.bots, signal).catch(() => {
      // Gateway temporarily unavailable: retry on next pass.
      this.#liveActivity.reset();
    });
    const devices = this.#db.prepare("SELECT device FROM registrations").all();
    if (!devices.some(({ device }) => typeof device === "string" && trusted.has(device)))
      return false;
    await this.#transport.checkReceipts(signal);
    const projected = source.current();
    let botMore = false;
    if (context.bots) {
      await withdrawHandledBots(
        this.#db,
        context.bots,
        trustedDeviceIds,
        signal,
        (recipient, message, forwardId, forwardSignal) =>
          this.#transport.deliver(recipient, message, forwardId, forwardSignal),
      );
      botMore = await sendPendingBots(
        this.#db,
        context.bots,
        trustedDeviceIds,
        signal,
        (recipient, id, content, badges, signal) =>
          this.#transport.send(recipient, id, content, badges, signal),
      );
    }
    if (!projected) return botMore;
    this.#syncProjectionBaseline(projected);
    this.#recordHandled((request) => projected.resolve(request));
    await withdrawHandled(
      this.#db,
      projected.inbox.entries,
      (request) => projected.resolve(request),
      trustedDeviceIds,
      signal,
      (entries) => badgeCounter(this.#db, entries),
      (recipient, message, forwardId, signal) =>
        this.#transport.deliver(recipient, message, forwardId, signal),
    );
    const terminalMore = await sendPending(
      this.#db,
      projected.inbox.entries,
      trustedDeviceIds,
      context,
      signal,
      this.#snapshotBaseline,
      this.#confirmedEventKeys,
      (entries) => badgeCounter(this.#db, entries),
      (recipient, id, content, badges, signal) =>
        this.#transport.send(recipient, id, content, badges, signal),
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
      this.#liveActivity.nextHeartbeatAt(),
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
