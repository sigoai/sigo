import {
  PUSH_BOT_QUESTION_CATEGORY,
  PUSH_REQUEST_CATEGORY,
  PUSH_UNREADABLE,
  pushAlertText,
  type PushContent,
} from "@sigo/notifications/contract";
import {
  AndroidImportance,
  AndroidNotificationVisibility,
  registerTaskAsync,
  scheduleNotificationAsync,
  setNotificationChannelAsync,
} from "expo-notifications";
import { Platform } from "react-native";

/** Background task name for decrypting and displaying Android data messages upon arrival. */
export const PUSH_TASK = "sigo.push-decrypt";
const WORKSPACE_CHANNEL = "workspace";
const HANDLED_CHANNEL = "workspace-handled";

export async function prepareAndroidPush() {
  if (Platform.OS !== "android") return;
  const visibility = { lockscreenVisibility: AndroidNotificationVisibility.PRIVATE };
  const workspace = { ...visibility, showBadge: false };
  await Promise.all([
    setNotificationChannelAsync("inbox", {
      ...visibility,
      name: "Inbox",
      importance: AndroidImportance.HIGH,
    }),
    setNotificationChannelAsync(WORKSPACE_CHANNEL, {
      ...workspace,
      name: "Workspace",
      importance: AndroidImportance.DEFAULT,
    }),
    // Android controls sound and vibration on the channel, even for local replacements.
    setNotificationChannelAsync(HANDLED_CHANNEL, {
      ...workspace,
      name: "Handled elsewhere",
      importance: AndroidImportance.LOW,
      sound: null,
      enableVibrate: false,
    }),
  ]);
  await registerTaskAsync(PUSH_TASK);
}

function categoryFor(content: PushContent | undefined) {
  if (!content || content.workspace || content.membership || content.state === "handled") return;
  if (content.bot)
    return content.bot.category === "question" ? PUSH_BOT_QUESTION_CATEGORY : undefined;
  if (content.state === "blocked") return PUSH_REQUEST_CATEGORY;
}

export async function displayAndroidPush(
  envelope: { registration: string; sealed: string },
  content: PushContent | undefined,
) {
  const categoryIdentifier = categoryFor(content);
  const workspace = content?.workspace || content?.membership;
  const silent = workspace && content.state === "handled";
  const channelId = silent ? HANDLED_CHANNEL : workspace ? WORKSPACE_CHANNEL : "inbox";
  // Use the same tag for a Task and its withdrawal, even when the channel changes.
  await scheduleNotificationAsync({
    ...(content?.collapse && { identifier: content.collapse }),
    content: {
      ...(content ? pushAlertText(content) : PUSH_UNREADABLE),
      data: envelope,
      ...(silent && { sound: false, vibrate: [] }),
      ...(categoryIdentifier !== undefined && { categoryIdentifier }),
    },
    trigger: { channelId },
  });
}
