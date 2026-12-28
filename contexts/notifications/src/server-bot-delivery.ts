import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { botPushTargetSchema, type BotPushTarget, type PushContent } from "./contract.ts";
import type { BotPushSource, Recipient } from "./server-types.ts";
import {
  PUSH_TTL_SECONDS,
  botCollapseOf,
  botThreadOf,
  fitPushContent,
  pushMessage,
  recipientSchema,
  seal,
} from "./server-types.ts";

export type DeliverPush = (
  recipient: Recipient,
  message: { to: string },
  forwardId: string,
  signal: AbortSignal,
) => Promise<{ body: unknown; via: string }>;

export type SendPush = (
  recipient: Recipient,
  id: string,
  content: PushContent,
  badges: (device: string) => number,
  signal: AbortSignal,
) => Promise<void>;

/** Replace unread Bot DecisionCard notifications with "Handled elsewhere" once settled. */
export async function withdrawHandledBots(
  db: DatabaseSync,
  botSource: BotPushSource,
  trustedDeviceIds: () => readonly string[],
  signal: AbortSignal,
  deliver: DeliverPush,
): Promise<void> {
  const trusted = new Set(trustedDeviceIds());
  const activeKeys = new Set(
    botSource
      .listAlerts()
      .filter((alert) => !alert.resolved)
      .map((alert) => alert.key),
  );
  const rows = db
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
  const replaced = db.prepare("UPDATE deliveries SET replaced_at = ?, handled_at = ? WHERE id = ?");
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
    if (botTarget.category === "pairing") continue;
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
      deliver(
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
export async function sendPendingBots(
  db: DatabaseSync,
  botSource: BotPushSource,
  trustedDeviceIds: () => readonly string[],
  signal: AbortSignal,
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
  if (!recipients.length) return false;
  const activeAlerts = botSource.listAlerts().filter((alert) => !alert.resolved);
  if (!activeAlerts.length) return false;
  const reserve = db.prepare(`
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
      sending.push(send(recipient, id, content, badges, signal));
    }
    if (sending.length >= 20) {
      await Promise.all(sending);
      return true;
    }
  }
  await Promise.all(sending);
  return false;
}
