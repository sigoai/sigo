import { registerPush } from "@sigo/notifications/client";
import {
  accountPushDevicePath,
  findWorkspacePushPayload,
  PUSH_BOT_QUESTION_CATEGORY,
  PUSH_REQUEST_CATEGORY,
  PUSH_UNREADABLE,
  pushAlertText,
  pushAssociatedData,
  pushContentSchema,
  pushEnvelopeSchema,
  type AccountPushRegistration,
  type WorkspacePushPayload,
} from "@sigo/notifications/contract";
import { readRelayOrigin } from "@sigo/relay/contract";
import {
  AESEncryptionKey,
  AESSealedData,
  CryptoDigestAlgorithm,
  aesDecryptAsync,
  digestStringAsync,
  randomUUID,
} from "expo-crypto";
import {
  AndroidImportance,
  AndroidNotificationVisibility,
  dismissNotificationAsync,
  getExpoPushTokenAsync,
  getPermissionsAsync,
  getPresentedNotificationsAsync,
  registerTaskAsync,
  requestPermissionsAsync,
  scheduleNotificationAsync,
  setNotificationCategoryAsync,
  setNotificationChannelAsync,
} from "expo-notifications";
import {
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  deleteItemAsync,
  getItemAsync,
  setItemAsync,
} from "expo-secure-store";
import { defineTask } from "expo-task-manager";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { z } from "zod";

import { readBearer } from "./account/account-client.ts";
import { relayConnectionFor } from "./environment/relay.ts";
import type { ComputerInbox } from "./inbox/account-inbox-feed.ts";
import { liveActivityKey } from "./live-activity-key.ts";
import { botQuestionActions, pushActions, stalePresented } from "./push-actions.ts";
import { gatewayCredentialFor } from "./push-credential.ts";
import { loadPreferences } from "./settings/preferences.ts";

const privateStorage = { keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY };
/**
 * Store the push key in the keychain shared with the Notification Service Extension (via App Group).
 * The extension needs read access while the screen is locked, so use AFTER_FIRST_UNLOCK.
 * Service and account queries must stay in sync with `plugins/notification-service/NotificationService.swift`.
 */
const pushKeyStorage = {
  keychainService: "sigo.push",
  keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  ...(Platform.OS === "ios" && { accessGroup: "group.sh.sigo.app" }),
};
const keySlot = (id: string) => `sigo.push-key.${id}`;
/** Background task name for decrypting and displaying Android data messages upon arrival. */
const PUSH_TASK = "sigo.push-decrypt";
const computerSlot = (id: string) => `sigo.push-computer.${id}`;
const ACCOUNT_PUSH_DEVICE_SLOT = "sigo.account-push-device";

/** Computer associated with a push registration (JSON in SecureStore): used to reconnect via Relay when tapping a reminder. */
const pushComputerSchema = z.object({ service: z.string(), environmentId: z.string().min(1) });
type PushComputer = z.infer<typeof pushComputerSchema>;

function readComputer(stored: string | null) {
  if (!stored) return;
  let json: unknown;
  try {
    json = JSON.parse(stored);
  } catch {
    // Corrupted storage entry: treat as registration not found.
    return;
  }
  const parsed = pushComputerSchema.safeParse(json);
  const origin = parsed.success ? readRelayOrigin(parsed.data.service) : undefined;
  if (!parsed.success || !origin) return;
  return { service: origin, environmentId: parsed.data.environmentId };
}

/**
 * Systems below Android 12 (API 31) do not support notification actions that require unlock first:
 * key and reply actions open the app and confirm on the Quick reply page instead (deviation from ADR-0007).
 */
export const CONFIRM_ACTIONS_IN_APP = Platform.OS === "android" && Platform.Version < 31;

/**
 * Register notification categories for terminal Needs you reminders and Bot question quick replies.
 * Bot guardrail, delivery, and error notifications deliberately have no action category so approval requires opening the app.
 */
export async function registerPushCategories(): Promise<void> {
  await Promise.all([
    setNotificationCategoryAsync(PUSH_REQUEST_CATEGORY, pushActions(CONFIRM_ACTIONS_IN_APP)),
    setNotificationCategoryAsync(
      PUSH_BOT_QUESTION_CATEGORY,
      botQuestionActions(CONFIRM_ACTIONS_IN_APP),
    ),
  ]);
}

/** Register encrypted reminders with a computer under the account (via Relay, sharing the terminal viewing connection). */
export async function enablePush(service: URL, environmentId: string, signal: AbortSignal) {
  if (Platform.OS === "android") {
    await setNotificationChannelAsync("inbox", {
      name: "Inbox",
      importance: AndroidImportance.HIGH,
      // Show only "Sigo" and placeholder on lock screen; reveal prompt text after unlock.
      lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
    });
    await registerTaskAsync(PUSH_TASK);
  }

  const permissions = await getPermissionsAsync();
  if (!permissions.granted && !(await requestPermissionsAsync()).granted) return "denied";
  await registerPushCategories();

  if (signal.aborted) throw new Error("Registration canceled.");
  const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
  const { data: token } = await getExpoPushTokenAsync(projectId ? { projectId } : {});
  if (signal.aborted) throw new Error("Registration canceled.");
  const computer: PushComputer = { service: service.origin, environmentId };
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify(computer));
  const idSlot = `sigo.push-registration.${digest}`;
  let registration = await getItemAsync(idSlot);
  let key = registration ? await getItemAsync(keySlot(registration), pushKeyStorage) : null;
  if (!registration || !key) {
    registration = randomUUID();
    key = await (await AESEncryptionKey.generate()).encoded("base64");
    // Save location and decryption info first to avoid losing receipts after server registration succeeds.
    await setItemAsync(keySlot(registration), key, pushKeyStorage);
    await setItemAsync(computerSlot(registration), JSON.stringify(computer), privateStorage);
    await setItemAsync(idSlot, registration, privateStorage);
  }
  // On iOS devices supporting Live Activities, include the display key so the computer seals the top Needs you item in Live Activity.
  const liveActivity = await liveActivityKey();
  const platform = Platform.OS === "ios" ? "ios" : "android";
  // Attach the official gateway credential when signed in to a custom service so the computer sends lock-screen notifications and Live Activities via the official gateway (SIGO-83).
  const gatewayCredential = await gatewayCredentialFor(
    service,
    { registration, token, platform },
    signal,
  );
  const { doneOnlyWhenAway } = loadPreferences();
  await registerPush(
    relayConnectionFor(service, environmentId).rpc,
    {
      registration,
      encryptionKey: key,
      token,
      platform,
      doneOnlyWhenAway,
      ...(liveActivity && { liveActivity }),
      ...(gatewayCredential && { gatewayCredential }),
    },
    signal,
  );
  // Best-effort sync of the direct account push token so Workspace pushes work even if computers are later unlinked.
  void registerAccountPush(service, { signal }).catch(() => undefined);
  return "enabled";
}

export async function readAccountPushDevice(): Promise<string | undefined> {
  const existing = await getItemAsync(ACCOUNT_PUSH_DEVICE_SLOT);
  if (existing && z.uuid().safeParse(existing).success) return existing;
}

async function getOrCreateAccountPushDevice(): Promise<string> {
  const existing = await readAccountPushDevice();
  if (existing) return existing;
  const created = randomUUID();
  await setItemAsync(ACCOUNT_PUSH_DEVICE_SLOT, created, privateStorage);
  return created;
}

/**
 * Registers this phone's Expo push token directly under the signed-in Account (ADR-0052) so mobile-only accounts
 * without linked computers still receive Workspace invitation and ownership transfer pushes.
 */
export async function registerAccountPush(
  service: URL,
  options?: { readonly prompt?: boolean; readonly signal?: AbortSignal },
): Promise<"enabled" | "denied"> {
  const permissions = await getPermissionsAsync();
  if (!permissions.granted) {
    if (!options?.prompt || !(await requestPermissionsAsync()).granted) return "denied";
  }
  const bearer = await readBearer(service);
  if (!bearer || options?.signal?.aborted) return "denied";
  const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
  const { data: token } = await getExpoPushTokenAsync(projectId ? { projectId } : {});
  if (options?.signal?.aborted) return "denied";
  const device = await getOrCreateAccountPushDevice();
  const platform = Platform.OS === "ios" ? "ios" : "android";
  // Without this mark the gateway sends nothing from a development Environment to this phone (ADR-0100).
  let encryptionKey: string | undefined;
  if (platform === "ios") {
    encryptionKey =
      (await getItemAsync(keySlot(device), pushKeyStorage)) ??
      (await (await AESEncryptionKey.generate()).encoded("base64"));
    await setItemAsync(keySlot(device), encryptionKey, pushKeyStorage);
  }
  const gatewayCredential = await gatewayCredentialFor(
    service,
    { registration: device, token, platform },
    options?.signal,
  );
  // Keep the prior route if issuance fails. The next foreground sync retries registration.
  if (gatewayCredential === null) return "denied";
  const registration: AccountPushRegistration = {
    ...(gatewayCredential && { gatewayCredential }),
    ...(encryptionKey && { encryptionKey }),
    token,
    platform,
    ...(__DEV__ && { development: true }),
  };
  const response = await fetch(new URL(accountPushDevicePath(device), service), {
    method: "PUT",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify(registration),
    ...(options?.signal && { signal: options.signal }),
  });
  await response.body?.cancel();
  return response.ok ? "enabled" : "denied";
}

/** Best-effort removal of this phone's direct Account push registration on sign-out. */
export async function unregisterAccountPush(service: URL): Promise<void> {
  try {
    const [device, bearer] = await Promise.all([
      getItemAsync(ACCOUNT_PUSH_DEVICE_SLOT),
      readBearer(service),
    ]);
    if (!device || !z.uuid().safeParse(device).success) return;
    await deleteItemAsync(keySlot(device), pushKeyStorage);
    if (!bearer) return;
    const response = await fetch(new URL(accountPushDevicePath(device), service), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${bearer}` },
    });
    await response.body?.cancel();
  } catch {
    // Sign-out proceeds even if the device is offline; stale tokens are pruned on delivery or account switch.
  }
}

/**
 * Keeps this phone's direct Account push token synced to the active Service whenever OS notification permission
 * is already granted, without prompting for permission on launch.
 */
export function useAccountPushSync(service: URL | undefined): void {
  useEffect(() => {
    if (!service) return;
    let active = true;
    const controller = new AbortController();
    const sync = () => {
      if (!active) return;
      void registerAccountPush(service, { signal: controller.signal }).catch(() => undefined);
    };
    sync();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") sync();
    });
    return () => {
      active = false;
      controller.abort();
      sub.remove();
    };
  }, [service]);
}

/** Register each computer in sequence; stop and return false if system notifications are not permitted. */
export async function registerPushAll(
  service: URL,
  environmentIds: readonly string[],
  signal: AbortSignal,
): Promise<boolean> {
  for (const environmentId of environmentIds)
    if ((await enablePush(service, environmentId, signal)) !== "enabled") return false;
  return true;
}

/**
 * Push preference changed: when system notifications are permitted, re-register each computer (preferences are stored per computer with the registration) and return true.
 * When notifications are not yet permitted, do not prompt for OS permission; keep the local preference to send on next registration and return false.
 */
export async function syncPushPreference(
  service: URL,
  environmentIds: readonly string[],
  signal: AbortSignal,
): Promise<boolean> {
  if (!(await getPermissionsAsync()).granted) return false;
  return registerPushAll(service, environmentIds, signal);
}

/** Decrypt the sealed content of a push notification and identify its computer. Throws if the key/registration is missing or content is tampered with. */
export async function decryptPush(data: unknown) {
  const { registration, sealed } = pushEnvelopeSchema.parse(data);
  const computer = readComputer(await getItemAsync(computerSlot(registration)));
  if (!computer) throw new Error("Computer for this notification was not found.");
  return { computer, content: await decryptContent(registration, sealed) };
}

async function decryptContent(registration: string, sealed: string) {
  const key = await getItemAsync(keySlot(registration), pushKeyStorage);
  if (!key) throw new Error("Device key for this notification was not found.");
  const plaintext = await aesDecryptAsync(
    AESSealedData.fromCombined(sealed),
    // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- import() is expo-crypto's official static factory returning a real instance.
    await AESEncryptionKey.import(key, "base64"),
    {
      additionalData: new TextEncoder().encode(pushAssociatedData(registration)),
    },
  );
  return pushContentSchema.parse(JSON.parse(new TextDecoder().decode(plaintext)));
}

export function decodeWorkspacePush(
  data: unknown,
): { readonly service: URL; readonly payload: WorkspacePushPayload } | undefined {
  const payload = findWorkspacePushPayload(data);
  if (!payload) return undefined;
  const service = readRelayOrigin(payload.service);
  if (!service) return undefined;
  return { service, payload };
}

export async function decodePush(data: unknown) {
  const { registration, sealed } = pushEnvelopeSchema.parse(findEnvelope(data) ?? data);
  const content = await decryptContent(registration, sealed);
  if (content.workspace) {
    const service = readRelayOrigin(content.workspace.service);
    if (!service) throw new Error("Invalid notification Service.");
    return {
      service,
      task: { ...content.workspace, title: content.title, message: pushAlertText(content).body },
      request: null,
      bot: null,
    };
  }
  const computer = readComputer(await getItemAsync(computerSlot(registration)));
  if (!computer) throw new Error("Computer for this notification was not found.");
  return {
    ...computer,
    target: { deliveryId: content.deliveryId },
    request: content.state === "blocked" ? content.request : null,
    bot: content.state === "handled" ? null : (content.bot ?? null),
  };
}

/** Locate the sealed envelope in the OS notification payload: Expo places data in `body` or `data`, possibly as a JSON string. */
export function findEnvelope(payload: unknown, depth = 0): unknown {
  let value = payload;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return;
    }
  }
  if (pushEnvelopeSchema.safeParse(value).success) return value;
  if (depth > 2 || typeof value !== "object" || value === null) return;
  for (const field of ["data", "body", "dataString"]) {
    if (field in value) {
      const found = findEnvelope((value as Record<string, unknown>)[field], depth + 1);
      if (found) return found;
    }
  }
}

/**
 * Android: the server sends data-only messages, so decrypt before display and schedule a local notification with decrypted title and body.
 * The notification data remains the sealed envelope so tapping follows the same `decodePush` verification path as iOS. Show a clear fallback if decryption fails.
 */
defineTask(PUSH_TASK, async ({ data, error }) => {
  if (Platform.OS !== "android" || error) return;
  const envelope = findEnvelope(data);
  if (!envelope) return;
  let text: { title: string; body: string } = PUSH_UNREADABLE;
  let collapse: string | null = null;
  let categoryIdentifier: string | undefined;
  try {
    const { content } = await decryptPush(envelope);
    text = pushAlertText(content);
    collapse = content.collapse;
    if (content.state !== "handled") {
      if (content.bot) {
        if (content.bot.category === "question") {
          categoryIdentifier = PUSH_BOT_QUESTION_CATEGORY;
        }
      } else if (content.state === "blocked") {
        categoryIdentifier = PUSH_REQUEST_CATEGORY;
      }
    }
  } catch {
    // Missing key or tampered content: keep the fallback prompt so the user re-registers on app open.
  }
  // Use the collapse key as the tag for reminders of the same request so "handled elsewhere" replaces the original notification. Only Needs you and Bot questions carry action buttons.
  await scheduleNotificationAsync({
    ...(collapse && { identifier: collapse }),
    content: {
      ...text,
      data: envelope as Record<string, unknown>,
      ...(categoryIdentifier !== undefined && { categoryIdentifier }),
    },
    trigger: { channelId: "inbox" },
  });
});

/**
 * On app open, reconcile presented notifications against Inbox (best-effort retraction): only inspect Sigo reminders belonging to the current service,
 * and dismiss those already handled elsewhere or no longer present in the computer's Inbox. Leave undecryptable ones untouched.
 */
export async function clearStalePresented(
  service: URL,
  inboxes: readonly ComputerInbox[],
): Promise<void> {
  const decoded = [];
  for (const notification of await getPresentedNotificationsAsync()) {
    const envelope = findEnvelope(notification.request.content.data);
    if (!envelope) continue;
    try {
      const { computer, content } = await decryptPush(envelope);
      if (computer.service.origin !== service.origin) continue;
      decoded.push({
        identifier: notification.request.identifier,
        environmentId: computer.environmentId,
        content,
      });
    } catch {
      // Leave undecryptable reminders to the user.
    }
  }
  const stale = stalePresented(decoded, inboxes);
  await Promise.all(
    decoded
      .filter((_, index) => stale[index])
      .map(({ identifier }) => dismissNotificationAsync(identifier)),
  );
}
