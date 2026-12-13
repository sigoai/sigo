import { authorizeOwners, itemRefKey, PALETTE_MEMORY_VISIT_LIMIT } from "@sigo/commands";
import { afterEach, describe, expect, it } from "vitest";

import {
  clearPaletteMemory,
  forgetPaletteOwners,
  PALETTE_MEMORY_STORAGE_PREFIX,
  readPaletteMemory,
  reconcilePaletteMemory,
  recordPaletteChoice,
  recordPaletteVisit,
  retainPaletteAccount,
} from "./palette-memory-storage.ts";

const SERVICE = "https://api.sigo.sh";
const OTHER = "https://self.example.com";
const leen = { origin: SERVICE, accountId: "acct-leen" };
const mei = { origin: SERVICE, accountId: "acct-mei" };
const NOW = Date.UTC(2026, 11, 13);

const alpha = { kind: "space", environmentId: "env-a", coreId: "c", spaceId: "sp-a" } as const;
const beta = { kind: "space", environmentId: "env-b", coreId: "c", spaceId: "sp-b" } as const;
const task = { kind: "task", workspaceId: "ws-1", taskId: "t-1" } as const;

function recentIds(account: typeof leen) {
  return readPaletteMemory(account).visits.map(({ itemId }) => itemId);
}

describe("palette memory storage", () => {
  afterEach(() => localStorage.clear());

  it("records visits per account and skips a repeat of the latest destination", () => {
    recordPaletteVisit(leen, alpha, NOW);
    recordPaletteVisit(leen, alpha, NOW + 1);
    recordPaletteVisit(leen, beta, NOW + 2);
    expect(recentIds(leen)).toEqual([itemRefKey(beta), itemRefKey(alpha)]);
    expect(readPaletteMemory(leen).visits[1]?.score).toBe(1);
    expect(recentIds(mei)).toEqual([]);
    const key = `${PALETTE_MEMORY_STORAGE_PREFIX}${encodeURIComponent(SERVICE)}:acct-leen`;
    expect(localStorage.getItem(key)).toContain('"accountId":"acct-leen"');
  });

  it("records which item a query chose, owned by that item", () => {
    recordPaletteChoice(leen, { query: "Al", scope: "root", ref: alpha }, NOW);
    expect(readPaletteMemory(leen).choices).toEqual([
      {
        scope: "root",
        query: "al",
        itemId: itemRefKey(alpha),
        owner: "environment:env-a",
        chosenAt: NOW,
      },
    ]);
  });

  it("falls back to empty memory when stored data is corrupt", () => {
    localStorage.setItem(
      `${PALETTE_MEMORY_STORAGE_PREFIX}${encodeURIComponent(SERVICE)}:acct-leen`,
      "{not json",
    );
    expect(recentIds(leen)).toEqual([]);
    recordPaletteVisit(leen, alpha, NOW);
    expect(recentIds(leen)).toEqual([itemRefKey(alpha)]);
  });

  it("forgets one Environment's or Workspace's entries for every account of a Service", () => {
    for (const account of [leen, mei]) {
      recordPaletteVisit(account, alpha, NOW);
      recordPaletteVisit(account, beta, NOW + 1);
      recordPaletteVisit(account, task, NOW + 2);
    }
    recordPaletteVisit({ origin: OTHER, accountId: "acct-leen" }, alpha, NOW);
    forgetPaletteOwners(SERVICE, ["environment:env-a", "workspace:ws-1"]);
    expect(recentIds(leen)).toEqual([itemRefKey(beta)]);
    expect(recentIds(mei)).toEqual([itemRefKey(beta)]);
    expect(recentIds({ origin: OTHER, accountId: "acct-leen" })).toEqual([itemRefKey(alpha)]);
  });

  it("clears every account of a Service on sign-out and keeps other Services", () => {
    recordPaletteVisit(leen, alpha, NOW);
    recordPaletteVisit({ origin: OTHER, accountId: "acct-leen" }, alpha, NOW);
    clearPaletteMemory(SERVICE);
    expect(recentIds(leen)).toEqual([]);
    expect(recentIds({ origin: OTHER, accountId: "acct-leen" })).toEqual([itemRefKey(alpha)]);
  });

  it("removes the previous account's memory when another account signs in to the same Service", () => {
    recordPaletteVisit(leen, alpha, NOW);
    recordPaletteVisit(mei, beta, NOW);
    retainPaletteAccount(mei);
    expect(recentIds(leen)).toEqual([]);
    expect(recentIds(mei)).toEqual([itemRefKey(beta)]);
  });

  it("reconciles on start: drops entries whose owner lost authorization", () => {
    recordPaletteVisit(leen, alpha, NOW);
    recordPaletteVisit(leen, beta, NOW + 1);
    recordPaletteChoice(leen, { query: "a", scope: "root", ref: alpha }, NOW);
    reconcilePaletteMemory(leen, authorizeOwners({ environmentIds: ["env-b"], workspaceIds: [] }));
    expect(recentIds(leen)).toEqual([itemRefKey(beta)]);
    expect(readPaletteMemory(leen).choices).toEqual([]);
  });

  it("keeps storage bounded", () => {
    for (let index = 0; index < PALETTE_MEMORY_VISIT_LIMIT + 20; index += 1)
      recordPaletteVisit(leen, { ...alpha, spaceId: `sp-${index}` }, NOW + index);
    expect(readPaletteMemory(leen).visits).toHaveLength(PALETTE_MEMORY_VISIT_LIMIT);
  });
});
