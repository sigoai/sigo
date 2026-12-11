import { describe, expect, test } from "vitest";

import { chatUsage, resetsLabel } from "./use-chat-usage.ts";

const NOW = new Date(2026, 11, 11, 13, 0).getTime();
const MINUTE = 60_000;

describe("chat usage", () => {
  test("words each window the agent reported, and when it was reported", () => {
    const usage = chatUsage(
      {
        state: "reported",
        reportedAt: NOW - 2 * MINUTE,
        windows: [
          { kind: "session", label: null, usedPercent: 34, resetsAt: NOW + 160 * MINUTE },
          { kind: "weekly", label: null, usedPercent: 12, resetsAt: null },
        ],
      },
      NOW,
    );
    expect(usage?.updated).toBe("Updated 2 min ago");
    expect(usage?.windows).toEqual([
      {
        name: "5-hour limit",
        short: "5-hour",
        usedPercent: 34,
        resets: resetsLabel(NOW + 160 * MINUTE, NOW),
      },
      { name: "Weekly limit", short: "weekly", usedPercent: 12 },
    ]);
  });

  test("names a reset on another day by its weekday, and a window past its reset as reset", () => {
    expect(resetsLabel(NOW + 30 * MINUTE, NOW)).toMatch(/^Resets 1:30\sPM$/);
    expect(resetsLabel(NOW + 4 * 24 * 60 * MINUTE, NOW)).toMatch(/^Resets Tue 1:00\sPM$/);
    const usage = chatUsage(
      {
        state: "reported",
        reportedAt: NOW - 400 * MINUTE,
        windows: [{ kind: "session", label: null, usedPercent: 100, resetsAt: NOW - MINUTE }],
      },
      NOW,
    );
    expect(usage?.windows[0]).toMatchObject({ usedPercent: 0, resets: "Reset" });
  });

  test("shows nothing without a reading", () => {
    expect(chatUsage(undefined, NOW)).toBeUndefined();
    expect(chatUsage({ state: "none" }, NOW)).toBeUndefined();
    expect(chatUsage({ state: "unreported", reportedAt: NOW }, NOW)).toBeUndefined();
  });
});
