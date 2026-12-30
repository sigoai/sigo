import type { NotificationPermissionsStatus } from "expo-notifications";
import { describe, expect, it, vi } from "vitest";

import { notificationPermission } from "./notification-status.ts";

// Enum values follow expo-notifications type declarations (iOS UNAuthorizationStatus).
vi.mock("expo-notifications", () => ({
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  IosAuthorizationStatus: { NOT_DETERMINED: 0, DENIED: 1, AUTHORIZED: 2, PROVISIONAL: 3 },
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: vi.fn() },
  Linking: { openURL: vi.fn(), openSettings: vi.fn() },
  Platform: { OS: "ios" },
}));

function ios(status: number) {
  return {
    granted: status === 2,
    canAskAgain: status === 0,
    ios: { status },
  } as unknown as NotificationPermissionsStatus;
}

function android(granted: boolean, canAskAgain: boolean) {
  return { granted, canAskAgain } as unknown as NotificationPermissionsStatus;
}

describe("notificationPermission", () => {
  it("reads iOS by its status, and a quiet delivery is allowed too", () => {
    expect(notificationPermission(ios(0))).toBe("unasked");
    expect(notificationPermission(ios(1))).toBe("denied");
    expect(notificationPermission(ios(2))).toBe("allowed");
    expect(notificationPermission(ios(3))).toBe("allowed");
  });

  it("reads Android by what it still lets the app ask", () => {
    expect(notificationPermission(android(true, true))).toBe("allowed");
    expect(notificationPermission(android(false, true))).toBe("unasked");
    expect(notificationPermission(android(false, false))).toBe("denied");
  });
});
