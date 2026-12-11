import type { NotificationPermissionsStatus } from "expo-notifications";
import { describe, expect, it, vi } from "vitest";

import { notificationStatusText } from "./notification-status.ts";

// Enum values follow expo-notifications type declarations (iOS UNAuthorizationStatus / UNShowPreviewsSetting).
vi.mock("expo-notifications", () => ({
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  IosAuthorizationStatus: { NOT_DETERMINED: 0, DENIED: 1, AUTHORIZED: 2, PROVISIONAL: 3 },
  IosAllowsPreviews: { NEVER: 0, ALWAYS: 1, WHEN_AUTHENTICATED: 2 },
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: vi.fn() },
  Linking: { openURL: vi.fn(), openSettings: vi.fn() },
  Platform: { OS: "ios" },
}));

function ios(status: number, allowsPreviews: number | null) {
  return {
    granted: status === 2,
    canAskAgain: status === 0,
    ios: { status, allowsPreviews },
  } as unknown as NotificationPermissionsStatus;
}

function android(granted: boolean, canAskAgain: boolean) {
  return { granted, canAskAgain } as unknown as NotificationPermissionsStatus;
}

describe("Needs you row shows system notification status", () => {
  it("reports iOS lock-screen preview settings", () => {
    expect(notificationStatusText(ios(2, 1))).toBe("Show issue summary on lock screen");
    expect(notificationStatusText(ios(2, 2))).toBe("Show issue summary when unlocked");
    expect(notificationStatusText(ios(2, 0))).toBe("Don't show issue summaries");
  });

  it("reports when iOS notifications are not determined or denied", () => {
    expect(notificationStatusText(ios(0, null))).toBe("Notifications not allowed yet");
    expect(notificationStatusText(ios(1, null))).toBe("Notifications off");
  });

  it("reports Android allowed, askable, or denied status", () => {
    expect(notificationStatusText(android(true, true))).toBe("Notifications enabled");
    expect(notificationStatusText(android(false, true))).toBe("Notifications not allowed yet");
    expect(notificationStatusText(android(false, false))).toBe("Notifications off");
  });
});
