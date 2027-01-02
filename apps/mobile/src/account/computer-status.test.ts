import { describe, expect, test } from "vitest";

import { computerStatus } from "./computer-status.ts";

const NOW = Date.parse("2026-11-25T12:00:00Z");

describe("computerStatus line for the computer list (IOSSettings)", () => {
  test("online computer shows relay and end-to-end encryption", () => {
    expect(computerStatus({ online: true, lastSeenAt: null }, NOW)).toBe(
      "Online · Relay · end-to-end encrypted",
    );
  });

  test("offline computer shows elapsed minutes, hours, or days", () => {
    expect(computerStatus({ online: false, lastSeenAt: new Date(NOW - 5 * 60_000) }, NOW)).toBe(
      "Offline 5 min",
    );
    expect(computerStatus({ online: false, lastSeenAt: new Date(NOW - 3_600_000) }, NOW)).toBe(
      "Offline 1 hour",
    );
    expect(computerStatus({ online: false, lastSeenAt: new Date(NOW - 3 * 3_600_000) }, NOW)).toBe(
      "Offline 3 hours",
    );
    expect(computerStatus({ online: false, lastSeenAt: new Date(NOW - 86_400_000) }, NOW)).toBe(
      "Offline 1 day",
    );
    expect(computerStatus({ online: false, lastSeenAt: new Date(NOW - 3 * 86_400_000) }, NOW)).toBe(
      "Offline 3 days",
    );
  });

  test("never-seen or just-disconnected computer shows Offline", () => {
    expect(computerStatus({ online: false, lastSeenAt: null }, NOW)).toBe("Offline");
    expect(computerStatus({ online: false, lastSeenAt: new Date(NOW - 10_000) }, NOW)).toBe(
      "Offline",
    );
  });
});
