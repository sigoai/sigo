import type { BotSummary } from "@sigo/bots/contract";
import { describe, expect, it } from "vitest";

import { botRows, botsThatWait, spentBots, type AccountBotEntry } from "./bot-rows.ts";

const MINUTE = 60_000;
const NOW = 100 * MINUTE;

function bot(id: string, overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    id,
    ownerConversationId: id,
    ownerConversationScope: "main",
    environmentId: "mac",
    name: id,
    preset: "issue-to-pr",
    avatar: { seed: 1, tone: 1 },
    responsibility: "Fixes bugs",
    runtime: "local",
    agentDriver: "claude-code",
    status: "active",
    createdAt: 100,
    updatedAt: 200,
    lastActivityAt: NOW - 9 * MINUTE,
    lastMessagePreview: "Add an index?",
    lastMessageSeq: 2,
    readSeq: 1,
    unread: true,
    needsYouCount: 0,
    inProgressCount: 0,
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

function entry(
  id: string,
  overrides: Partial<BotSummary> = {},
  rest: Partial<AccountBotEntry> = {},
) {
  return {
    environmentId: "mac",
    environmentName: "Mac mini",
    online: true,
    bot: bot(id, overrides),
    ...rest,
  };
}

describe("rows of the Bots list (IOSBotsList)", () => {
  it("keeps the order in which the Bots were made, whatever waits or was last active", () => {
    const rows = botRows(
      [
        entry("third", { createdAt: 3, needsYouCount: 2, lastActivityAt: NOW }),
        entry("first", { createdAt: 1 }),
        entry("second", { createdAt: 2, inProgressCount: 1 }),
      ],
      NOW,
    );
    expect(
      rows.map(
        ({
          entry: {
            bot: { id },
          },
          needs,
          runs,
          time,
        }) => [id, needs, runs, time],
      ),
    ).toEqual([
      ["first", false, false, "9m"],
      ["second", false, true, ""],
      ["third", true, false, ""],
    ]);
  });

  it("says why a Bot does not work, and a Bot that cannot work does not wait for its owner", () => {
    const entries = [
      entry("away", { needsYouCount: 1 }, { online: false, queuedEvents: 2 }),
      entry("one event", {}, { online: false, queuedEvents: 1 }),
      entry("spent", { needsYouCount: 1, runtime: "cloud" }, { quotaExhausted: true }),
      entry("paused", { status: "paused", inProgressCount: 1 }),
      // What it asked before it was paused can still be answered.
      entry("paused and asks", { status: "paused", needsYouCount: 1 }),
      // A Cloud computer that sleeps wakes up by itself.
      entry("asleep", { runtime: "cloud" }, { online: false }),
      entry("new", { lastMessagePreview: " ", responsibility: "" }),
    ];
    const lines = Object.fromEntries(
      botRows(entries, NOW).map(
        ({
          entry: {
            bot: { id },
          },
          line,
          off,
          time,
        }) => [id, [line, off, time]],
      ),
    );
    expect(lines).toEqual({
      away: ["Mac mini is offline \u00b7 2 events wait", true, ""],
      "one event": ["Mac mini is offline \u00b7 1 event waits", true, ""],
      spent: ["Paused until tomorrow", true, ""],
      paused: ["Paused", true, ""],
      "paused and asks": ["Add an index?", false, "9m"],
      asleep: ["Add an index?", false, "9m"],
      new: ["Nothing to do", false, ""],
    });
    expect(botsThatWait(entries)).toBe(1);
  });

  it("names the one Bot without cloud time, and counts several", () => {
    const spent = { quotaExhausted: true };
    expect(spentBots([entry("Iris")])).toBeUndefined();
    expect(spentBots([entry("Iris", {}, spent), entry("Other")])?.text).toBe(
      "Iris goes on tomorrow.",
    );
    expect(spentBots([entry("Iris", {}, spent), entry("Other", {}, spent)])?.text).toBe(
      "2 Bots go on tomorrow.",
    );
  });
});
