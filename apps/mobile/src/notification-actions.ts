import { answerDecisionCard } from "@sigo/bots/client";
import { PUSH_PLACEHOLDER } from "@sigo/notifications/contract";
import { requestIdentity, type InboxRequest } from "@sigo/terminals/contract";
import { requireOptionalNativeModule } from "expo";
import {
  addNotificationResponseReceivedListener,
  dismissNotificationAsync,
  getLastNotificationResponse,
  scheduleNotificationAsync,
  type NotificationResponse,
} from "expo-notifications";
import {
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  deleteItemAsync,
  getItemAsync,
  setItemAsync,
} from "expo-secure-store";
import { Platform } from "react-native";
import { z } from "zod";

import { parkedOwner } from "./account/parked-accounts.ts";
import { markInboxEntry, replyInboxRequest } from "./environment-api.ts";
import { mobileDeviceLabel } from "./environment/device-label.ts";
import { relayConnectionFor } from "./environment/relay.ts";
import { botPushActionIntent, isBotQuestionAction, pushActionIntent } from "./push-actions.ts";
import {
  CONFIRM_ACTIONS_IN_APP,
  decryptPush,
  findEnvelope,
  registerPushCategories,
} from "./push-notifications.ts";

// Lock-screen notification actions (run without opening the app): key and text replies run in the background after unlock via the same
// `inbox/reply` check as Quick reply; stale or unconfirmed outcomes post a local notice that opens Quick reply to show details or current state.
// Mark read and snooze do not require unlock; when locked and device keys/registrations are unreadable ("accessible after first unlock"), queue them and flush on next foreground.

/** Reply over Relay takes three round trips (verify, send, re-read); matches the Quick reply timeout. */
const REPLY_TIMEOUT_MS = 25_000;
/** Timeout for background mark actions: iOS grants only a few dozen seconds for background execution. */
const MARK_TIMEOUT_MS = 10_000;
/** Read/snooze marks that could not be sent while locked: stores only the sealed envelope and action, readable after first unlock. */
const PENDING_MARKS = "sigo.push-pending-marks";
const pendingStorage = { keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const pendingMarksSchema = z.array(
  z.object({ envelope: z.unknown(), action: z.enum(["read", "snooze"]) }),
);

/**
 * iOS: after launching the app in the background for a notification action, the native layer (`patches/expo-notifications@58.1.9.patch`)
 * holds the background assertion until we finish here so the app is not suspended before sending the key over Relay. Capped at ~25s natively.
 */
const emitter = requireOptionalNativeModule<{ finishNotificationResponse?: (key: string) => void }>(
  "ExpoNotificationsEmitter",
);

function finishResponse(response: NotificationResponse) {
  if (Platform.OS !== "ios") return;
  emitter?.finishNotificationResponse?.(
    `${response.notification.request.identifier}\n${response.actionIdentifier}`,
  );
}

/** Flag on local notification data: tapping it opens Quick reply (to show stale explanation or current state) instead of opening the Terminal after verification. */
export const OPEN_QUICK_REPLY = "sigo.quickReply";

async function readPendingMarks() {
  // A locked keychain can fail between sending and removing a mark. Propagate the
  // read failure so a read-modify-write never replaces the existing queue with an empty one.
  const stored = await getItemAsync(PENDING_MARKS, pendingStorage);
  if (!stored) return [];
  try {
    const parsed = pendingMarksSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

type PendingMark = z.infer<typeof pendingMarksSchema>[number];

/** Serialize read-modify-write operations on the pending mark queue so flushing does not overwrite marks added concurrently. */
let queue: Promise<void> = Promise.resolve();

function withQueue(task: () => Promise<void>): Promise<void> {
  const next = queue.then(task);
  queue = next.catch(() => undefined);
  return next;
}

async function writePendingMarks(marks: PendingMark[]) {
  if (marks.length) await setItemAsync(PENDING_MARKS, JSON.stringify(marks), pendingStorage);
  else await deleteItemAsync(PENDING_MARKS, pendingStorage);
}

// SecureStore can be unavailable before the first unlock. Retain just the sealed
// marks in memory until the next successful write, including a foreground flush.
let unsaved: PendingMark[] = [];

async function persistPendingMarks() {
  const marks = await readPendingMarks();
  if (unsaved.length === 0) return marks;
  const combined = [...marks, ...unsaved].slice(-50);
  await writePendingMarks(combined);
  unsaved = [];
  return combined;
}

function queueMark(envelope: unknown, action: "read" | "snooze") {
  return withQueue(async () => {
    unsaved = [...unsaved, { envelope, action }].slice(-50);
    await persistPendingMarks();
  });
}

async function sendMark(envelope: unknown, action: "read" | "snooze") {
  const { computer, content } = await decryptPush(envelope);
  if (!content.request) return;
  // Its mark waits until that account is in use again.
  if (await parkedOwner(computer.service, computer.environmentId))
    throw new Error("The account of this computer is not in use.");
  await markInboxEntry(
    relayConnectionFor(computer.service, computer.environmentId),
    requestIdentity(content.request),
    action,
    AbortSignal.timeout(MARK_TIMEOUT_MS),
  );
}

let flushing: Promise<void> | undefined;

/** Flush read/snooze marks queued while locked when returning to foreground; ones that still fail stay queued. Single flush at a time. */
export function flushPendingMarks(): Promise<void> {
  flushing ??= flush().finally(() => {
    flushing = undefined;
  });
  return flushing;
}

async function flush() {
  let pending: PendingMark[] = [];
  await withQueue(async () => {
    pending = await persistPendingMarks();
  });
  const sent: string[] = [];
  for (const mark of pending) {
    try {
      await sendMark(mark.envelope, mark.action);
      sent.push(JSON.stringify(mark));
    } catch {
      // Still cannot send: keep in the queue.
    }
  }
  if (!sent.length) return;
  // New marks may have been queued while sending: re-read the queue and remove only the sent entries.
  await withQueue(async () => {
    const left = [];
    for (const mark of await readPendingMarks()) {
      const index = sent.indexOf(JSON.stringify(mark));
      if (index === -1) left.push(mark);
      else sent.splice(index, 1);
    }
    await writePendingMarks(left);
  });
}

/** Post a local notice that opens Quick reply; replaces any prior notice with the same collapse key (Android tag). */
async function notifyOutcome(
  envelope: unknown,
  title: string,
  body: string,
  collapse: string | null,
) {
  await scheduleNotificationAsync({
    ...(collapse && { identifier: collapse }),
    content: {
      title,
      body,
      data: { ...(envelope as Record<string, unknown>), [OPEN_QUICK_REPLY]: true },
      interruptionLevel: "active",
    },
    trigger: null,
  });
}

const NO_SUCH_OPTION =
  "Not sent: this question has no such option. Tap to answer it in the Bot conversation.";
const STALE = "Not sent: this request is stale. Tap to see who handled it.";
const UNCONFIRMED = "Could not confirm delivery. Tap to check this request.";

/** The phone reaches only the computers of the account in use (decision 0243). Says so, and is true, for another one. */
async function belongsToOther(
  envelope: unknown,
  { computer, content }: Awaited<ReturnType<typeof decryptPush>>,
): Promise<boolean> {
  const owner = await parkedOwner(computer.service, computer.environmentId).catch(() => undefined);
  if (!owner) return false;
  await notifyOutcome(
    envelope,
    content.title,
    `Not sent: this is for ${owner.name}. Tap to switch and answer.`,
    content.collapse,
  );
  return true;
}

async function reply(envelope: unknown, input: Parameters<typeof replyInboxRequest>[2]) {
  let decrypted;
  try {
    decrypted = await decryptPush(envelope);
  } catch {
    // Cannot decrypt (device key missing or registration revoked): title and collapse key are unavailable, so use the placeholder title to prompt checking in the app.
    await notifyOutcome(envelope, PUSH_PLACEHOLDER.title, UNCONFIRMED, null);
    return;
  }
  if (await belongsToOther(envelope, decrypted)) return;
  const { computer, content } = decrypted;
  const request: InboxRequest | null = content.state === "blocked" ? content.request : null;
  if (!request) {
    await notifyOutcome(envelope, content.title, STALE, content.collapse);
    return;
  }
  try {
    const result = await replyInboxRequest(
      relayConnectionFor(computer.service, computer.environmentId),
      request,
      input,
      AbortSignal.timeout(REPLY_TIMEOUT_MS),
    );
    if (result.status === "sent") return;
    await notifyOutcome(envelope, content.title, STALE, content.collapse);
  } catch {
    // Disconnected or timed out: delivery is uncertain, so do not auto-retry.
    await notifyOutcome(envelope, content.title, UNCONFIRMED, content.collapse);
  }
}

async function replyBotQuestion(envelope: unknown, identifier: string, userText?: string) {
  let decrypted;
  try {
    decrypted = await decryptPush(envelope);
  } catch {
    await notifyOutcome(envelope, PUSH_PLACEHOLDER.title, UNCONFIRMED, null);
    return;
  }
  if (await belongsToOther(envelope, decrypted)) return;
  const { computer, content } = decrypted;
  const intent = botPushActionIntent(identifier, content, userText);
  const bot = content.bot;
  if (intent.kind !== "bot_answer" || !bot) {
    // The buttons are fixed per category, so one can name an option this question does not have.
    await notifyOutcome(envelope, content.title, NO_SUCH_OPTION, content.collapse);
    return;
  }
  try {
    const { rpc } = relayConnectionFor(computer.service, computer.environmentId);
    const result = await answerDecisionCard(
      rpc,
      {
        botId: bot.botId,
        cardId: bot.cardId,
        expectedVersion: bot.cardVersion,
        answer: intent.answer,
        deviceLabel: mobileDeviceLabel().name,
      },
      AbortSignal.timeout(REPLY_TIMEOUT_MS),
    );
    if (result.ok) return;
    const staleBody =
      result.reason === "expired"
        ? "Not sent: this question has expired. Tap to open the Bot conversation."
        : result.reason === "already_settled" || result.reason === "conflict"
          ? result.card?.answeredBy
            ? `Not sent: already handled on ${result.card.answeredBy}.`
            : "Not sent: already handled elsewhere."
          : "Not sent: this question is no longer active.";
    await notifyOutcome(envelope, content.title, staleBody, content.collapse);
  } catch {
    await notifyOutcome(envelope, content.title, UNCONFIRMED, content.collapse);
  }
}

/** Handle a background notification action; tapping the notification itself and actions requiring in-app confirmation are left to the UI. */
async function handle(response: NotificationResponse) {
  const { actionIdentifier, userText, notification } = response;
  if (isBotQuestionAction(actionIdentifier)) {
    if (CONFIRM_ACTIONS_IN_APP) return;
    const envelope = findEnvelope(notification.request.content.data);
    if (!envelope) return;
    await dismissNotificationAsync(notification.request.identifier).catch(() => undefined);
    await replyBotQuestion(envelope, actionIdentifier, userText).catch(() => undefined);
    return;
  }
  const intent = pushActionIntent(actionIdentifier, userText);
  if (intent.kind === "none" || (intent.kind === "reply" && CONFIRM_ACTIONS_IN_APP)) return;
  const envelope = findEnvelope(notification.request.content.data);
  if (!envelope) return;
  // Android does not auto-dismiss notifications on action tap; iOS already dismissed it and calling again is a no-op.
  await dismissNotificationAsync(notification.request.identifier).catch(() => undefined);
  if (intent.kind === "reply") {
    await reply(envelope, intent.input).catch(() => undefined);
    return;
  }
  try {
    await sendMark(envelope, intent.action);
  } catch {
    await queueMark(envelope, intent.action).catch(() => undefined);
  }
}

let handled: string | undefined;

function receive(response: NotificationResponse) {
  // On cold launch, the same response appears both as last response and via the listener: deduplicate by notification and action.
  const key = `${response.notification.request.identifier}\n${response.actionIdentifier}`;
  if (handled === key) return;
  handled = key;
  void handle(response).finally(() => finishResponse(response));
}

/**
 * Call as early as possible in the JS entry point: when the OS wakes the app in the background for a notification action,
 * UI may not be mounted yet, so the listener must be attached first. Also re-registers notification categories for upgraded installs.
 */
export function listenNotificationActions(): void {
  addNotificationResponseReceivedListener(receive);
  const last = getLastNotificationResponse();
  if (last) receive(last);
  void registerPushCategories().catch(() => undefined);
}
