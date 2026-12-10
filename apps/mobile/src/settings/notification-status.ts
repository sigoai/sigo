import {
  getPermissionsAsync,
  IosAllowsPreviews,
  IosAuthorizationStatus,
  requestPermissionsAsync,
  type NotificationPermissionsStatus,
} from "expo-notifications";
import { useEffect, useState } from "react";
import { AppState, Linking, Platform } from "react-native";

// "Needs you" row: whether to show issue summaries on the lock screen is delegated to the OS (ADR-0007); this only reflects current OS permission and preview settings.

/** Format OS notification settings into a single status line; iOS includes preview settings, Android only granted status. */
export function notificationStatusText(permissions: NotificationPermissionsStatus): string {
  const ios = permissions.ios;
  if (ios) {
    if (ios.status === IosAuthorizationStatus.DENIED) return "Notifications off";
    if (ios.status === IosAuthorizationStatus.NOT_DETERMINED)
      return "Notifications not allowed yet";
    if (ios.allowsPreviews === IosAllowsPreviews.ALWAYS) return "Show issue summary on lock screen";
    if (ios.allowsPreviews === IosAllowsPreviews.WHEN_AUTHENTICATED)
      return "Show issue summary when unlocked";
    if (ios.allowsPreviews === IosAllowsPreviews.NEVER) return "Don't show issue summaries";
    return "Notifications enabled";
  }
  if (permissions.granted) return "Notifications enabled";
  return permissions.canAskAgain ? "Notifications not allowed yet" : "Notifications off";
}

/** Current OS notification status; re-read when returning to foreground (user may have just returned from system settings). Undefined until read. */
export function useNotificationStatus(): string | undefined {
  const [status, setStatus] = useState<string>();
  useEffect(() => {
    let current = true;
    function read() {
      getPermissionsAsync().then(
        (permissions) => {
          if (current) setStatus(notificationStatusText(permissions));
        },
        () => {
          // Failed to read system status: keep the previous text.
        },
      );
    }
    read();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") read();
    });
    return () => {
      current = false;
      subscription.remove();
    };
  }, []);
  return status;
}

/**
 * Open Sigo's system notification settings. iOS uses `UIApplicationOpenNotificationSettingsURLString` (iOS 15.4+) to jump directly
 * to notifications; falls back to the app settings page if unsupported (or on Android).
 */
export async function openNotificationSettings(): Promise<void> {
  const permissions = await getPermissionsAsync().catch(() => undefined);
  if (permissions && !permissions.granted && permissions.canAskAgain) {
    await requestPermissionsAsync();
    return;
  }
  if (Platform.OS === "ios") {
    try {
      await Linking.openURL("app-settings:notifications");
      return;
    } catch {
      // URL scheme not recognized by OS: fall back to app settings page.
    }
  }
  await Linking.openSettings();
}
