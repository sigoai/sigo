import { describe, expect, test } from "vitest";

import {
  BOT_PRESETS,
  BOT_BEAT_PICTURES,
  botHalftonePath,
  formatWorkedDuration,
  isBotUnread,
  isBotWorking,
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
    expect(botHalftonePath(5)).toBe(botHalftonePath(5));
    expect(botHalftonePath(5)).not.toBe(botHalftonePath(6));

    const cycled = nextBotAvatar({ seed: 5, tone: 5 });
    expect(cycled).toEqual({ seed: 6, tone: 1 });
  });

  test("a Bot works while it has something in progress, needs nobody and can run", () => {
    const bot = {
      inProgressCount: 1,
      needsYouCount: 0,
      runtime: "local",
      status: "active",
    } as const;
    const here = { online: true, quotaExhausted: false };
    expect(isBotWorking(bot, here)).toBe(true);
    expect(isBotWorking({ ...bot, inProgressCount: 0 }, here)).toBe(false);
    expect(isBotWorking({ ...bot, needsYouCount: 1 }, here)).toBe(false);
    expect(isBotWorking({ ...bot, status: "paused" }, here)).toBe(false);
    expect(isBotWorking(bot, { ...here, quotaExhausted: true })).toBe(false);
    expect(isBotWorking(bot, { ...here, online: false })).toBe(false);
    expect(isBotWorking({ ...bot, runtime: "cloud" }, { ...here, online: false })).toBe(true);
  });

  test("gives every Bot faint and strong dots, and closes from the still mark to half of it", () => {
    const radii = (path: string) =>
      [...path.matchAll(/a([\d.]+) /g)].map((match) => Number(match[1]));
    for (let seed = 1; seed <= 30; seed += 1) {
      const dots = radii(botHalftonePath(seed));
      expect(Math.min(...dots)).toBe(0.43);
      expect(Math.max(...dots)).toBeGreaterThan(1.3);
    }
    const still = botHalftonePath(1, 9);
    const strip = botHalftonePath(1, 9, BOT_BEAT_PICTURES);
    expect(strip.startsWith(still)).toBe(true);
    const sizes = radii(strip);
    const dots = radii(still).length;
    expect(sizes).toHaveLength(BOT_BEAT_PICTURES * dots);
    const picture = (at: number) => sizes.slice(at * dots, (at + 1) * dots);
    // Drawn first is the brightest spot, which is still whole when the edge, drawn last, has nearly shrunk.
    expect(picture(11)[0]).toBe(picture(0)[0]);
    expect(picture(13).at(-1)).toBe(picture(25).at(-1));
    expect(picture(13).at(-1)).toBeLessThan(picture(0).at(-1)!);
    expect(Math.max(...picture(25))).toBeLessThan(Math.max(...picture(0)) * 0.7);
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
