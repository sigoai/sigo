import process from "node:process";

import { describe, expect, it } from "vitest";

import { ownerKey } from "./owner.ts";
import { emptyPaletteMemory, recordChoice, recordVisit } from "./palette-memory.ts";
import { rankItems, type RankableItem } from "./ranking.ts";

// Performance budget from SIGO-734: filtering and ranking 5k Palette items fits in 8ms (half a 60 Hz frame).
// Measure process CPU time and compare the fastest of several runs so scheduler contention from parallel test
// workers does not fail the budget; a real regression increases CPU work in every run.
const ITEM_COUNT = 5000;
const BUDGET_MS = 8;
const RUNS = 21;
const NOW = Date.UTC(2026, 11, 10);

const WORDS = [
  "sigo",
  "web",
  "desktop",
  "relay",
  "deploy",
  "script",
  "terminal",
  "palette",
  "agent",
  "bot",
];
const CJK_WORDS = ["修复", "部署", "脚本", "终端", "面板"];
const STATUSES = ["Needs you", "In progress", "Done", "Idle", "Error"] as const;

function fixtureItems(): RankableItem[] {
  return Array.from({ length: ITEM_COUNT }, (_, index) => {
    const word = (offset: number) => WORDS[(index * 7 + offset) % WORDS.length] ?? "x";
    const kind = index % 4;
    const title =
      kind === 0
        ? `${word(0)}-${word(3)}-${index}`
        : kind === 1
          ? `${word(1)} ${word(5)} ${word(2)} for ${word(4)}`
          : kind === 2
            ? `${CJK_WORDS[index % CJK_WORDS.length]}${CJK_WORDS[(index + 2) % CJK_WORDS.length]}任务 ${index}`
            : `~/repos/${word(2)}/${word(6)}/src/${word(0)}${index}.ts`;
    return {
      id: `item:${index}`,
      title,
      searchTerms: kind === 1 ? [`PAY-${index}`] : [],
      owner: ownerKey({ kind: "environment", environmentId: `env-${index % 5}` }),
      status: STATUSES[index % STATUSES.length],
    };
  });
}

function fixtureMemory() {
  let memory = emptyPaletteMemory("acct");
  for (let index = 0; index < 1000; index += 1) {
    const owner = ownerKey({ kind: "environment", environmentId: `env-${(index * 5) % 5}` });
    memory = recordVisit(memory, { itemId: `item:${index * 5}`, owner }, NOW - index * 60_000);
  }
  for (let index = 0; index < 500; index += 1) {
    const owner = ownerKey({ kind: "environment", environmentId: "env-0" });
    memory = recordChoice(
      memory,
      { query: `q${index}`, scope: "root", itemId: `item:${index * 5}`, owner },
      NOW,
    );
  }
  return memory;
}

function fastestMs(run: () => void): number {
  for (let warmup = 0; warmup < 5; warmup += 1) run();
  const samples: number[] = [];
  for (let sample = 0; sample < RUNS; sample += 1) {
    const start = process.cpuUsage();
    run();
    const usage = process.cpuUsage(start);
    samples.push((usage.user + usage.system) / 1000);
  }
  return Math.min(...samples);
}

describe("rankItems performance", () => {
  const items = fixtureItems();
  const memory = fixtureMemory();
  const revoked = ownerKey({ kind: "environment", environmentId: "env-4" });
  const isOwnerAuthorized = (owner: string) => owner !== revoked;

  it.each(["s", "sw", "web", "dep scr", "srcts", "部署", "pay-12", "zzzz"])(
    `filters and ranks ${ITEM_COUNT} items for %j within ${BUDGET_MS}ms`,
    (query) => {
      const elapsed = fastestMs(() => {
        rankItems(items, { query, scope: "root", now: NOW, isOwnerAuthorized, memory });
      });
      expect(elapsed).toBeLessThan(BUDGET_MS);
    },
  );

  // The Tasks of a Workspace match by words, and most of them carry a label.
  const taskItems = items.map((item, index) =>
    Object.assign({}, item, {
      wordMatch: { labels: index % 4 === 0 ? [] : [{ name: CJK_WORDS[index % 5] ?? "" }] },
    }),
  );
  it.each(["s", "web sigo", "部署", "修复 web", "zzzz"])(
    `finds ${ITEM_COUNT} items by words for %j within ${BUDGET_MS}ms`,
    (query) => {
      const elapsed = fastestMs(() => {
        rankItems(taskItems, { query, scope: "root", now: NOW, isOwnerAuthorized, memory });
      });
      expect(elapsed).toBeLessThan(BUDGET_MS);
    },
  );
});
