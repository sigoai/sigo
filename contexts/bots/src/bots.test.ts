import { describe, expect, test } from "vitest";

import {
  BOT_PRESETS,
  botHalftonePath,
  formatWorkedDuration,
  isBotUnread,
  nextBotAvatar,
  partitionSidebarBots,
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

  test("formats worked durations and partitions paused sidebar Bots accurately", () => {
    expect(formatWorkedDuration(4_200)).toBe("Worked for 4s");
    expect(formatWorkedDuration(360_000)).toBe("Worked for 6m");
    expect(formatWorkedDuration(4_320_000)).toBe("Worked for 1h 12m");

    const base = {
      environmentId: "env-1",
      preset: "issue-to-pr" as const,
      avatar: { seed: 1, tone: 1 as const },
      responsibility: "",
      runtime: "local" as const,
      agentDriver: "claude-code" as const,
      createdAt: 1000,
      updatedAt: 1000,
      lastActivityAt: 1000,
      lastMessagePreview: "Hi",
      lastMessageSeq: 2,
      readSeq: 2,
      unread: false,
      needsYouCount: 0,
      inProgressCount: 0,
      pausedAt: null,
      soulUpdatedAt: 1000,
      soulUpdatedBy: "user" as const,
      memoryUpdatedAt: 1000,
      memoryUpdatedBy: "user" as const,
      memoryNoteCount: 0,
    };

    const bots = [
      { ...base, id: "bot-active", name: "Nova", status: "active" as const },
      {
        ...base,
        id: "bot-paused-idle",
        name: "IdlePaused",
        status: "paused" as const,
        pausedAt: 2000,
      },
      {
        ...base,
        id: "bot-paused-open",
        name: "OpenPaused",
        status: "paused" as const,
        pausedAt: 2000,
      },
      {
        ...base,
        id: "bot-paused-pending",
        name: "PendingPaused",
        status: "paused" as const,
        pausedAt: 2000,
        needsYouCount: 1,
      },
    ];

    const partitioned = partitionSidebarBots(bots, "bot-paused-open");
    expect(partitioned.visible.map((b) => b.id)).toEqual([
      "bot-active",
      "bot-paused-open",
      "bot-paused-pending",
    ]);
    expect(partitioned.pausedFolded.map((b) => b.id)).toEqual(["bot-paused-idle"]);
    expect(isBotUnread({ lastMessageSeq: 3, readSeq: 2 })).toBe(true);
    expect(isBotUnread({ lastMessageSeq: 3, readSeq: 3 })).toBe(false);
  });
});
