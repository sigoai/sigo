import type { BotSummary } from "@sigo/bots/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => void store.set(key, value)),
}));

const {
  botPrefKey,
  buildMobileBotRows,
  parseBotPreferences,
  toggleBotPrefKey,
  toggleBotPreference,
  BOT_PREFS_STORAGE_KEY,
} = await import("./bot-preferences.ts");

function makeBot(id: string, overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id,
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
    autonomyLevel: "routine_questions",
    guardrails: [],
    ...overrides,
  };
}

beforeEach(() => {
  store.clear();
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
    expect(rows[1]?.subtitle).toBe("Paused · cloud time used up");

    // Muting hides amber badge count without deleting or pausing the Bot.
    expect(rows[2]?.muted).toBe(true);
    expect(rows[2]?.pendingCount).toBe(0);
    expect(rows[2]?.desaturated).toBe(false);
  });

  it("persists mute and pin toggles safely in SecureStore and tolerates malformed storage", async () => {
    expect(parseBotPreferences("{bad json")).toEqual({ muted: [], pinned: [] });
    const next = await toggleBotPreference("pinned", "env-mac", "bot-1");
    expect(next.pinned).toEqual(["env-mac:bot-1"]);
    expect(JSON.parse(store.get(BOT_PREFS_STORAGE_KEY) ?? "{}")).toEqual({
      muted: [],
      pinned: ["env-mac:bot-1"],
    });
  });
});
