import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  inboxRequestSchema,
  type InboxRequest,
  type InboxResolution,
  type TerminalInbox,
} from "@sigo/terminals/contract";

import { PUSH_PLACEHOLDER, type PushContent } from "./contract.ts";
import type { DeliverPush, SendPush } from "./server-bot-delivery.ts";
import { baseAlert, reminderKey } from "./server-types.ts";
import {
  PUSH_TTL_SECONDS,
  TAIL_LINES,
  WITHDRAWN,
  alertsOf,
  collapseOf,
  fitPushContent,
  pushMessage,
  recipientSchema,
  sameReference,
  seal,
  threadOf,
  type PushContext,
  type Recipient,
} from "./server-types.ts";

/**
 * Withdrawal: when a request has been handled elsewhere (or superseded, or the terminal finished), replace unread alerts on each device
 * with "Handled elsewhere" using the same collapse key. Best-effort once; reconciliation on app open and verification on tap
 * remain the guarantee. Skipped if core is temporarily unavailable or verification cannot run.
 */
export async function withdrawHandled(
  db: DatabaseSync,
  entries: TerminalInbox["entries"],
  resolve: (request: InboxRequest) => InboxResolution,
  trustedDeviceIds: () => readonly string[],
  signal: AbortSignal,
  badgesFor: (entries: TerminalInbox["entries"]) => (device: string) => number,
  deliver: DeliverPush,
): Promise<void> {
  const trusted = new Set(trustedDeviceIds());
  const rows = db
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
  const replaced = db.prepare("UPDATE deliveries SET replaced_at = ? WHERE id = ?");
  const badges = badgesFor(entries);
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
      deliver(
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

export async function sendPending(
  db: DatabaseSync,
  entries: TerminalInbox["entries"],
  trustedDeviceIds: () => readonly string[],
  context: PushContext,
  signal: AbortSignal,
  snapshotBaseline: Set<string>,
  confirmedEventKeys: Set<string>,
  badgesFor: (entries: TerminalInbox["entries"]) => (device: string) => number,
  send: SendPush,
): Promise<boolean> {
  const trusted = new Set(trustedDeviceIds());
  const recipients = db
    .prepare(
      `SELECT device, registration, key AS encryptionKey, token, platform, registered_at AS registeredAt,
           done_only_when_away AS doneOnlyWhenAway
         FROM registrations WHERE token <> '' AND platform IN ('ios', 'android')`,
    )
    .all()
    .map((row) => recipientSchema.parse(row))
    .filter(({ device }) => trusted.has(device));
  const reserve = db.prepare(`
      INSERT OR IGNORE INTO deliveries (id, device, request_key, request, state, sent_to, sent_at, alert, read_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  const sending: Promise<void>[] = [];
  const badges = badgesFor(entries);
  for (const entry of entries) {
    for (const alert of alertsOf(entry)) {
      signal.throwIfAborted();
      if (snapshotBaseline.has(alert.key)) continue;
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
        confirmedEventKeys.delete(alert.key);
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
        sending.push(send(recipient, id, content, badges, signal));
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

/**
 * Badge count per device: requests still in Needs you, not marked read/muted/snoozed by the environment, that were pushed to this device and remain unread.
 * Foreground-suppressed alerts are excluded; computed at send time (after delivery rows are persisted) since counts reflect delivered alerts.
 */
export function badgeCounter(
  db: DatabaseSync,
  entries: TerminalInbox["entries"],
): (device: string) => number {
  const keys = new Map<string, string[]>();
  for (const entry of entries) {
    const { mark } = entry;
    if (entry.state !== "needs_you" || mark.read || mark.muted || mark.snoozedUntil !== null)
      continue;
    const alert = baseAlert(entry);
    if (!alert) continue;
    const own = [alert.key];
    if (mark.remindedAt !== null) own.push(reminderKey(alert.key, mark.remindedAt));
    keys.set(alert.key, own);
  }
  const unread = db.prepare(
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
