import { describe, expect, it } from "vitest";

import { NO_INBOX_MARK, type InboxEntry } from "./inbox.ts";
import { terminalPaletteItems, type TerminalPaletteSnapshot } from "./palette-items.ts";

const environmentId = "env-1";

function entry(overrides: Partial<InboxEntry>): InboxEntry {
  return {
    reference: { environmentId, coreId: "core-1", terminalId: "t2" },
    createdAt: 1,
    group: "attention",
    state: "needs_you",
    title: "SIGO-13 收尾",
    agent: "claude",
    kind: "question",
    message: "Move to done?",
    progress: null,
    since: 2,
    turn: 1,
    parent: null,
    cwd: "/repo/sigo",
    request: null,
    mark: NO_INBOX_MARK,
    ...overrides,
  };
}

const cores: TerminalPaletteSnapshot["cores"] = [
  {
    coreId: "core-1",
    terminals: [
      { terminalId: "t1", name: "zsh", title: "", state: "live" },
      { terminalId: "t2", name: "pnpm dev", title: "", state: "live" },
      { terminalId: "t3", name: "finished", title: "", state: "finished" },
      { terminalId: "s1", name: "scratch", title: "", state: "live", scratch: true },
    ],
  },
  {
    coreId: "machine-1",
    machine: { name: "tx" },
    terminals: [{ terminalId: "m1", name: "remote", title: "", state: "live" }],
  },
];

function items(overrides: Partial<TerminalPaletteSnapshot> = {}) {
  return terminalPaletteItems({
    environmentId,
    computer: "MacBook Pro",
    offline: false,
    cores,
    entries: [],
    spaceName: (coreId, address) => (coreId === "core-1" && address === "t1" ? "高层" : undefined),
    ...overrides,
  });
}

describe("terminalPaletteItems", () => {
  it("lists reported terminals first, then other live terminals once, skipping finished and Scratch", () => {
    const rows = items({
      entries: [
        entry({}),
        entry({ reference: { environmentId, coreId: "core-1", terminalId: "s1" }, title: "stale" }),
        entry({ reference: { environmentId: "env-2", coreId: "core-1", terminalId: "t1" } }),
      ],
    });
    expect(rows.map(({ title, subtitle }) => [title, subtitle])).toEqual([
      ["SIGO-13 收尾", "MacBook Pro · sigo"],
      ["zsh", "MacBook Pro · 高层"],
      ["remote", "MacBook Pro · tx"],
    ]);
    expect(rows[0]?.accessories).toEqual({ agentState: "Needs you" });
    expect(rows[1]?.ref).toEqual({
      kind: "terminal",
      environmentId,
      coreId: "core-1",
      address: "t1",
    });
  });

  it("maps a reported error to Error and other groups to canonical agent states", () => {
    const rows = items({
      entries: [
        entry({ state: "error" }),
        entry({
          reference: { environmentId, coreId: "core-1", terminalId: "t1" },
          group: "active",
          state: "in_progress",
        }),
      ],
    });
    expect(rows.slice(0, 2).map(({ accessories }) => accessories?.agentState)).toEqual([
      "Error",
      "In progress",
    ]);
  });

  it("marks every row of an offline computer as Offline", () => {
    const rows = items({ offline: true });
    expect(rows.map(({ subtitle }) => subtitle)).toEqual([
      "MacBook Pro · 高层 · Offline",
      "MacBook Pro · Offline",
      "MacBook Pro · tx · Offline",
    ]);
    expect(rows.every(({ accessories }) => accessories?.offline)).toBe(true);
  });
});
