import type { BotSummary } from "@sigo/bots/contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { botPrefKey, buildMobileBotRows, toggleBotPrefKey } from "./bot-preferences.ts";

const key = "sigo.bots-prefs";

function makeBot(id: string, overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id,
    ownerConversationId: id,
    ownerConversationScope: "main" as const,
    environmentId: "env-mac",
    name: id,
    preset: "issue-to-pr",
    avatar: { seed: 1, tone: 1 },
    responsibility: "Fix bugs",
    runtime: "local",
    agentDriver: "claude-code",
    status: "active",
    createdAt: 100,
    updatedAt: 200,
    lastActivityAt: 200,
    lastMessagePreview: "Checking Sentry #88213",
    lastMessageSeq: 2,
    readSeq: 1,
    unread: true,
    needsYouCount: 0,
    inProgressCount: 1,
    pausedAt: null,
    soulUpdatedAt: 100,
    soulUpdatedBy: "user",
    memoryUpdatedAt: 100,
    memoryUpdatedBy: "user",
    memoryNoteCount: 0,
    autonomyLevel: "answer_for_me",
    guardrails: [],
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("mobile Bot list preferences and row projection (IOSBotsList)", () => {
  it("orders pinned Bots first, highlights pending counts unless muted, and desaturates offline/paused/quota-exhausted rows", () => {
    const entries = [
      {
        environmentId: "env-mac",
        environmentName: "MacBook",
        online: false,
        queuedEvents: 2,
        bot: makeBot("pr", { name: "PR acceptance", lastActivityAt: 400 }),
      },
      {
        environmentId: "env-cloud",
        environmentName: "Cloud",
        online: true,
        bot: makeBot("iris", {
          name: "Iris",
          runtime: "cloud",
          needsYouCount: 2,
          lastActivityAt: 300,
          lastMessagePreview: "#43 guardrail awaiting your approval",
        }),
      },
      {
        environmentId: "env-cloud",
        environmentName: "Cloud",
        online: true,
        quotaExhausted: true,
        bot: makeBot("sweep", { name: "Dependency sweep", runtime: "cloud", lastActivityAt: 500 }),
      },
    ];

    const prefs = toggleBotPrefKey(
      toggleBotPrefKey({ muted: [], pinned: [] }, "pinned", botPrefKey("env-mac", "pr")),
      "muted",
      botPrefKey("env-cloud", "iris"),
    );

    const rows = buildMobileBotRows(entries, prefs);
    expect(rows.map((r) => r.entry.bot.name)).toEqual([
      "PR acceptance",
      "Dependency sweep",
      "Iris",
    ]);

    expect(rows[0]?.pinned).toBe(true);
    expect(rows[0]?.desaturated).toBe(true);
    expect(rows[0]?.subtitle).toBe("MacBook offline · 2 queued");

    expect(rows[1]?.desaturated).toBe(true);
    expect(rows[1]?.subtitle).toBe("Paused · cloud time used up today");

    // Muting hides amber badge count without deleting or pausing the Bot.
    expect(rows[2]?.muted).toBe(true);
    expect(rows[2]?.pendingCount).toBe(0);
    expect(rows[2]?.desaturated).toBe(false);
  });

  it("persists mute and pin toggles in SQLite and tolerates malformed storage", async () => {
    localStorage.setItem(key, "{bad json");
    vi.resetModules();
    const { toggleBotPreference } = await import("./bot-preferences.ts");
    const next = await toggleBotPreference("pinned", "env-mac", "bot-1");
    expect(next.pinned).toEqual(["env-mac:bot-1"]);
    expect(JSON.parse(localStorage.getItem(key) ?? "{}")).toEqual({
      muted: [],
      pinned: ["env-mac:bot-1"],
    });
  });

  it("stores preference lists beyond SecureStore's size limit and rolls back on write failure", async () => {
    const muted = Array.from({ length: 300 }, (_, index) => `computer:bot-${index}`);
    localStorage.setItem(key, JSON.stringify({ muted, pinned: [] }));
    vi.resetModules();
    const { toggleBotPreference } = await import("./bot-preferences.ts");
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("SQLite unavailable");
    });
    await expect(toggleBotPreference("pinned", "env-mac", "bot-1")).rejects.toThrow(key);
    write.mockRestore();
    expect(await toggleBotPreference("pinned", "env-mac", "bot-2")).toEqual({
      muted,
      pinned: ["env-mac:bot-2"],
    });
    expect(localStorage.getItem(key)?.length).toBeGreaterThan(2048);
  });
});
