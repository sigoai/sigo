import { describe, expect, test } from "vitest";

import {
  BOT_PRESETS,
  botHalftonePath,
  formatWorkedDuration,
  isBotUnread,
  nextBotAvatar,
} from "./contract.ts";

describe("@sigo/bots contract helpers", () => {
  test("provides the 4 canonical presets and deterministic cycling halftone avatars", () => {
    expect(BOT_PRESETS.map((p) => p.id)).toEqual([
      "issue-to-pr",
      "sentry-hotfix",
      "pr-acceptance",
      "blank",
    ]);
    const pathA = botHalftonePath(5, 7);
    const pathB = botHalftonePath(5, 7);
    const pathC = botHalftonePath(6, 7);
    expect(pathA).toBe(pathB);
    expect(pathA).not.toBe(pathC);
    expect(pathA).toContain("M");

    const cycled = nextBotAvatar({ seed: 5, tone: 5 });
    expect(cycled).toEqual({ seed: 6, tone: 1 });
  });

  test("formats worked durations and tells unread Bots", () => {
    expect(formatWorkedDuration(4_200)).toBe("Worked for 4s");
    expect(formatWorkedDuration(360_000)).toBe("Worked for 6m");
    expect(formatWorkedDuration(4_320_000)).toBe("Worked for 1h 12m");

    expect(isBotUnread({ lastMessageSeq: 3, readSeq: 2 })).toBe(true);
    expect(isBotUnread({ lastMessageSeq: 3, readSeq: 3 })).toBe(false);
  });
});
