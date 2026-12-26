import type { LayoutView } from "@sigo/layout/client";
import { NO_INBOX_MARK, type InboxEntry, type TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, it } from "vitest";

import { computerTree, foldedMark, insideOf, insideWords } from "./computer-tree.ts";

const NOW = 10 * 60 * 60_000;
const HOUR = 60 * 60_000;

const machine = (name: string, state: string) => ({
  id: name,
  name,
  state,
  since: null,
  why: null,
  host: null,
  version: null,
});
const live = (terminalId: string, title = `${terminalId} shell`) => ({
  terminalId,
  name: null,
  title,
  state: "live" as const,
});
const directory: TerminalDirectory = {
  environmentId: "env",
  name: "MacBook Pro",
  cores: [
    {
      coreId: "local",
      name: "default",
      terminals: ["main", "tests", "shell", "helper", "wt", "loose"].map((id) => live(id)),
    },
    {
      coreId: "vps",
      name: "vps",
      machine: machine("vps-tokyo", "connected"),
      terminals: [live("api")],
    },
    { coreId: "gpu", name: "gpu", machine: machine("gpu-box", "disconnected"), terminals: [] },
  ],
};
const pane = (terminal: string) => ({
  id: `pane-${terminal}`,
  type: "block",
  content: { terminal },
});
const space = (id: string, name: string, terminals: string[]) => ({
  id,
  name,
  tabs: terminals.map((terminal) => ({ id: `tab-${terminal}`, name: null, root: pane(terminal) })),
});
const checkout = (path: string, linked: boolean) => ({
  commonDir: "/repos/sigo/.git",
  checkout: { path, branch: linked ? "feat/x" : "main", linked },
  worktrees: [],
});
const layouts = [
  {
    version: 1,
    value: {
      spaces: [
        space("sigo", "sigo", ["main", "tests", "shell"]),
        space("other", "acme-app", []),
        space("wt", "checkout", ["wt"]),
      ],
    },
    repositories: {
      sigo: checkout("/repos/sigo", false),
      wt: checkout("/repos/sigo/.worktrees/x", true),
    },
  },
  { version: 1, value: { spaces: [space("api", "service-api", ["api"])] } },
  undefined,
] as unknown as (LayoutView | undefined)[];

function entry(
  terminalId: string,
  group: InboxEntry["group"],
  extra: Partial<InboxEntry> = {},
): InboxEntry {
  return {
    reference: { environmentId: "env", coreId: "local", terminalId },
    createdAt: 1,
    group,
    state: null,
    title: `${terminalId} title`,
    agent: "claude",
    kind: null,
    message: null,
    progress: null,
    since: NOW - HOUR,
    turn: 1,
    parent: null,
    cwd: null,
    request: null,
    mark: NO_INBOX_MARK,
    ...extra,
  };
}

const build = (entries: readonly InboxEntry[], off = false) =>
  computerTree({ directory, layouts, failedCoreIds: new Set(), entries, off, now: NOW });

describe("computerTree", () => {
  it("lists a worktree under its Space and the Spaces of a Remote machine under that machine", () => {
    const { groups } = build([]);
    expect(
      groups.map((group) => [
        group.machine?.name,
        group.spaces.map(({ space: { name }, worktree }) => (worktree ? `> ${name}` : name)),
      ]),
    ).toEqual([
      [undefined, ["sigo", "> checkout", "acme-app"]],
      ["vps-tokyo", ["service-api"]],
      ["gpu-box", []],
    ]);
    expect(groups[1]?.machine?.note).toBe("");
    expect(groups[2]?.machine?.note).not.toBe("");
  });

  it("keeps the agents of a Space in the order of its tabs, whatever their state", () => {
    const { groups } = build([entry("tests", "attention"), entry("main", "idle")]);
    expect(groups[0]?.spaces[0]?.agents.map(({ name }) => name)).toEqual([
      "main title",
      "tests title",
    ]);
  });

  it("says when an agent was done, in bold until it is opened", () => {
    const read = { ...NO_INBOX_MARK, read: true };
    const { groups } = build([
      entry("main", "done", { message: " Two shortcuts are fixed " }),
      entry("tests", "done", { mark: read }),
      entry("shell", "active"),
    ]);
    const rows = groups[0]?.spaces[0]?.agents;
    expect(rows).toMatchObject([
      { time: "1h", strong: true, mark: undefined, line: "Two shortcuts are fixed" },
      { time: "1h", strong: false, mark: undefined, line: undefined },
      { time: "", strong: false, mark: "working" },
    ]);
  });

  it("gives a helper no row, and makes its agent need you when the helper does", () => {
    const parent = { environmentId: "env", coreId: "local", terminalId: "main" };
    const { groups, outside } = build([
      entry("main", "active"),
      entry("helper", "attention", { parent, detached: true }),
    ]);
    expect(groups[0]?.spaces[0]?.agents).toMatchObject([{ name: "main title", mark: "needs" }]);
    // Its terminal still runs outside of every tab, so it stays in reach there.
    expect(outside.map(({ name }) => name)).toEqual(["helper shell", "loose shell"]);
  });

  it("claims nothing about a computer out of reach", () => {
    const { groups } = build([entry("main", "attention"), entry("tests", "active")], true);
    const agents = groups[0]?.spaces[0]?.agents ?? [];
    expect(agents).toHaveLength(2);
    expect(agents.every(({ mark, strong, time }) => !mark && !strong && time === "")).toBe(true);
  });
});

describe("insideOf", () => {
  const said = (...entries: InboxEntry[]) => {
    const inside = insideOf(build(entries).groups[0]?.spaces[0]?.agents ?? []);
    return inside && [inside.mark, insideWords(inside)];
  };
  it("counts what needs you, and what works only when nothing does", () => {
    expect(said(entry("main", "active"), entry("tests", "attention"))).toEqual([
      "needs",
      "1 needs you",
    ]);
    expect(said(entry("main", "attention"), entry("tests", "attention"))).toEqual([
      "needs",
      "2 need you",
    ]);
    expect(said(entry("main", "active"), entry("tests", "active"))).toEqual([
      "working",
      "2 working",
    ]);
    expect(said(entry("main", "done"))).toBeUndefined();
  });
});

describe("foldedMark", () => {
  it("says what a folded Space hides, what needs you first", () => {
    const agentsFor = (...entries: InboxEntry[]) =>
      build(entries).groups[0]?.spaces[0]?.agents ?? [];
    expect(foldedMark(agentsFor(entry("main", "active"), entry("tests", "attention")))).toBe(
      "needs",
    );
    expect(foldedMark(agentsFor(entry("main", "active")))).toBe("working");
    expect(foldedMark(agentsFor(entry("main", "done")))).toBeUndefined();
  });
});
