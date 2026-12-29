import {
  getPermissionsAsync,
  IosAuthorizationStatus,
  requestPermissionsAsync,
  type NotificationPermissionsStatus,
} from "expo-notifications";
import { useEffect, useState } from "react";
import { AppState, Linking, Platform } from "react-native";

/** Whether the phone lets Sigo notify: yes, no, or it was never asked. */
export type NotificationPermission = "allowed" | "denied" | "unasked";

export function notificationPermission(
  permissions: NotificationPermissionsStatus,
): NotificationPermission {
  if (permissions.ios) {
    if (permissions.ios.status === IosAuthorizationStatus.DENIED) return "denied";
    if (permissions.ios.status === IosAuthorizationStatus.NOT_DETERMINED) return "unasked";
    return "allowed";
  }
  if (permissions.granted) return "allowed";
  return permissions.canAskAgain ? "unasked" : "denied";
}

/** The current answer of the phone, read again on return from its settings. Undefined until read. */
export function useNotificationPermission(): NotificationPermission | undefined {
  const [permission, setPermission] = useState<NotificationPermission>();
  useEffect(() => {
    let current = true;
    function read() {
      getPermissionsAsync().then(
        (permissions) => {
          if (current) setPermission(notificationPermission(permissions));
        },
        () => {
          // Failed to read the system's answer: keep the previous one.
        },
      );
    }
    read();
    // The system's own question also makes the app inactive and active again.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") read();
    });
    return () => {
      current = false;
      subscription.remove();
    };
  }, []);
  return permission;
}

/**
 * Asks for permission when the phone still lets the app ask, else opens Sigo's notification settings. iOS has a URL for
 * those (iOS 15.4+); where it is unknown, and on Android, the app's own page in the system settings opens.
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
