import { expect, test } from "nsh/test";
import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  SidebarSpaceSliceVm,
  SidebarTerminalSliceVm,
} from "sigo-native";

import {
  makeFixtureInboxEntry,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import type { SidebarRow } from "./sidebar-row.ts";
import { buildSidebarTree, type SidebarTreeInput } from "./sidebar-tree.ts";

const terminal = (over: Partial<SidebarTerminalSliceVm>): SidebarTerminalSliceVm => ({
  coreId: "core",
  terminalId: "t1",
  title: "",
  programKey: "claude",
  isAgent: true,
  resting: false,
  ...over,
});

function build(
  terminals: readonly SidebarTerminalSliceVm[],
  entries: InboxEntrySliceVm[],
  over: Partial<SidebarTreeInput> = {},
  extraSpaces: (space: SidebarSpaceSliceVm) => readonly SidebarSpaceSliceVm[] = () => [],
) {
  const slice = makeFixtureSidebarSpaces();
  const computers = slice.computers.map((computer): ComputerGroupSliceVm => {
    const [space] = computer.spaces;
    if (!space) return computer;
    return Object.assign(computer, {
      spaces: [Object.assign(space, { terminals }), ...extraSpaces(space)],
    });
  });
  return buildSidebarTree({
    spaces: { ...slice, computers },
    inbox: makeFixtureSidebarInbox({ entries }),
    bots: undefined,
    current: { home: false, route: "", terminal: null },
    computerFolds: [],
    unfolded: new Set(),
    folded: new Set(),
    verificationCodes: new Map(),
    deviceApprovals: 0,
    nowMs: 0,
    ...over,
  });
}

const outline = (rows: readonly SidebarRow[]) =>
  rows.map((row) => `${"  ".repeat(row.level)}${row.name}${row.mark ? ` (${row.mark})` : ""}`);

test("lists the agents of a Space and of its worktrees under one folder", () => {
  const tree = build(
    [
      terminal({ terminalId: "t1" }),
      terminal({ terminalId: "dev", title: "pnpm dev", programKey: "pnpm", isAgent: false }),
      terminal({ terminalId: "rest", title: "zsh", isAgent: false, resting: true }),
    ],
    [
      makeFixtureInboxEntry({ terminalId: "t1", title: "Fix login" }),
      makeFixtureInboxEntry({ terminalId: "t2", title: "Audit keys", state: "In progress" }),
    ],
    {},
    (space) => [
      {
        ...space,
        spaceId: "space-2",
        displayName: "sigo-keys",
        nested: true,
        parentSpaceId: "space-1",
        terminals: [terminal({ terminalId: "t2" })],
      },
    ],
  );
  expect(outline(tree.computers)).toEqual([
    "This computer (needs)",
    "  sigo (needs)",
    "    Fix login (needs)",
    "    pnpm dev (work)",
    "    Audit keys (work)",
  ]);
  // A plain terminal has no agent, so its row draws the terminal mark.
  expect(tree.computers.map((row) => row.program)).toEqual(["", "", "claude", "", "claude"]);
  expect(tree.home.extra).toBe("1");
});

test("lists a pinned agent once, and nothing inside a folder that is closed", () => {
  const terminals = [terminal({ terminalId: "t1" }), terminal({ terminalId: "t2" })];
  const entries = [
    makeFixtureInboxEntry({ terminalId: "t1", title: "Fix login", pinned: true }),
    makeFixtureInboxEntry({ terminalId: "t2", title: "Audit keys", state: "In progress" }),
  ];
  const tree = build(terminals, entries, { folded: new Set(["space:local:core-fixture:space-1"]) });
  expect(outline(tree.pinned)).toEqual(["Fix login (needs)"]);
  expect(outline(tree.computers)).toEqual(["This computer (work)", "  sigo (work)"]);
});

test("shows the helpers of the agent in front only, one level in", () => {
  const terminals = [terminal({ terminalId: "t1" })];
  const entries = [
    makeFixtureInboxEntry({ terminalId: "t1", title: "Fix login", state: "In progress" }),
    makeFixtureInboxEntry({
      terminalId: "h1",
      title: "Read the tests",
      state: "In progress",
      parentCoreId: "core",
      parentTerminalId: "t1",
    }),
  ];
  expect(outline(build(terminals, entries).computers)).not.toContain("      Read the tests (work)");
  const current = {
    home: false,
    route: "",
    terminal: { environmentId: "local", coreId: "core", terminalId: "h1" },
  };
  const rows = build(terminals, entries, { current }).computers;
  expect(outline(rows).at(-1)).toBe("      Read the tests (work)");
  expect(rows.filter((row) => row.selected).map((row) => row.name)).toEqual(["Read the tests"]);
});

test("the same terminal ID on two computers is two rows, and one of them is in front", () => {
  const slice = makeFixtureSidebarSpaces();
  const [self] = slice.computers;
  const [space] = self?.spaces ?? [];
  if (!self || !space) throw new Error("the fixture has one computer with one Space");
  const on = (environmentId: string, name: string): ComputerGroupSliceVm => ({
    ...self,
    environmentId,
    name,
    isSelf: environmentId === "local",
    spaces: [{ ...space, environmentId, terminals: [terminal({ terminalId: "t7" })] }],
  });
  const { computers } = build(
    [],
    [
      makeFixtureInboxEntry({ terminalId: "t7", title: "Here", state: "In progress" }),
      makeFixtureInboxEntry({ environmentId: "mini", terminalId: "t7", title: "There" }),
    ],
    {
      spaces: { ...slice, computers: [on("local", "This computer"), on("mini", "Mac mini")] },
      computerFolds: [{ environmentId: "mini", open: true }],
      unfolded: new Set(["space:mini:core-fixture:space-1"]),
      current: {
        home: false,
        route: "",
        terminal: { environmentId: "mini", coreId: "core", terminalId: "t7" },
      },
    },
  );
  expect(outline(computers)).toEqual([
    "This computer (work)",
    "  sigo (work)",
    "    Here (work)",
    "Mac mini (needs)",
    "  sigo (needs)",
    "    There (needs)",
  ]);
  const agents = computers.filter((row) => row.target.kind === "agent");
  expect(agents.map((row) => row.selected)).toEqual([false, true]);
  expect(new Set(agents.map((row) => row.key)).size).toBe(2);
});

test("draws a waiting Bot task on its Bot, and never as an agent", () => {
  const task = makeFixtureInboxEntry({
    target: { kind: "botTask", environmentId: "env-local", botId: "bot-sentry", taskId: "task" },
    botAvatar: { seed: 3, tone: 3 },
    title: "Approve the hotfix",
  });
  const agent = makeFixtureInboxEntry({ terminalId: "t1", title: "Fix login" });
  const bots = makeFixtureBotsSlice("populated", "off", false, false, false);
  const tree = build([terminal({ terminalId: "t1" })], [task, agent], { bots });
  expect(tree.bots.find((row) => row.key === "bot:bot-sentry")?.mark).toBe("needs");
  expect(outline(tree.computers)).toEqual([
    "This computer (needs)",
    "  sigo (needs)",
    "    Fix login (needs)",
  ]);
  expect(tree.home.extra).toBe("2");
});

test("an online computer has a +, and an offline one says so in its row", () => {
  const slice = makeFixtureSidebarSpaces();
  const [self] = slice.computers;
  if (!self) throw new Error("the fixture has one computer");
  const other = { ...self, environmentId: "tokyo", name: "vps-tokyo", isSelf: false, spaces: [] };
  const rowOf = (computer: ComputerGroupSliceVm) => {
    const { computers } = build([], [], { spaces: { ...slice, computers: [self, computer] } });
    const row = computers.find((item) => item.key === "computer:tokyo");
    return { label: row?.addLabel, off: row?.addOff };
  };
  expect(rowOf(other)).toEqual({
    label: "New Space on vps-tokyo",
    off: false,
  });
  expect(rowOf({ ...other, status: "offline", online: false })).toEqual({ label: "", off: false });
});

const onMachine = (space: SidebarSpaceSliceVm, online: boolean): SidebarSpaceSliceVm => ({
  ...space,
  coreId: "gpu",
  displayName: "training",
  machineName: "gpu-box",
  isRemoteMachine: true,
  online,
  terminals: [],
});

function buildWithMachine(machine: { online: boolean; spaceCount: number }, activeCoreId?: string) {
  const slice = makeFixtureSidebarSpaces();
  const computers = slice.computers.map((computer): ComputerGroupSliceVm => ({
    ...computer,
    spaces: computer.spaces.flatMap((space) =>
      machine.spaceCount > 0 ? [space, onMachine(space, machine.online)] : [space],
    ),
    remoteMachines: [
      {
        environmentId: computer.environmentId,
        id: "gpu",
        name: "gpu-box",
        state: machine.online ? "connected" : "disconnected",
        online: machine.online,
        freshness: "fresh",
        why: null,
        terminalCount: 0,
        spaceCount: machine.spaceCount,
      },
    ],
  }));
  const spaces = { ...slice, computers, ...(activeCoreId !== undefined && { activeCoreId }) };
  return build([], [], { spaces }).computers;
}

test("a Remote machine shows through its Spaces, and has a row only offline or without one", () => {
  const drawn = (machine: { online: boolean; spaceCount: number }) =>
    buildWithMachine(machine).map(
      ({ name, extra, off }) => `${name}${extra && ` / ${extra}`}${off ? " (off)" : ""}`,
    );
  expect(drawn({ online: true, spaceCount: 1 })).toEqual([
    "This computer",
    "sigo",
    "training / gpu-box",
  ]);
  expect(drawn({ online: false, spaceCount: 1 })).toEqual([
    "This computer",
    "sigo",
    "training / gpu-box (off)",
    "gpu-box / Offline (off)",
  ]);
  expect(drawn({ online: true, spaceCount: 0 })).toEqual([
    "This computer",
    "sigo",
    "gpu-box / No Spaces",
  ]);
});

test("the same Space id on two cores is two rows, and only the one in front is selected", () => {
  const rows = buildWithMachine({ online: true, spaceCount: 1 }, "gpu");
  expect(rows.filter((row) => row.selected).map((row) => row.key)).toEqual([
    "space:local:gpu:space-1",
  ]);
  expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
});

test("only the computer in use is open, until the person opens or folds one", () => {
  const expanded = (
    activeEnvironmentId: string,
    computerFolds: SidebarTreeInput["computerFolds"],
  ) =>
    build([], [], {
      spaces: { ...makeFixtureSidebarSpaces(), activeEnvironmentId },
      computerFolds,
    }).computers[0]?.expanded;
  expect(expanded("local", [])).toBe(true);
  expect(expanded("another", [])).toBe(false);
  expect(expanded("another", [{ environmentId: "local", open: true }])).toBe(true);
  expect(expanded("local", [{ environmentId: "local", open: false }])).toBe(false);
});
