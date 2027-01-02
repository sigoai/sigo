import { parsePageAddress } from "@sigo/commands";
import { expect, test } from "nsh/test";
import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  OperationApprovalSliceVm,
  SidebarInboxSliceVm,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
  SidebarTerminalSliceVm,
} from "sigo-native";

import { countNeedsYou } from "../inbox/needs-you.ts";
import {
  makeFixtureApproval,
  makeFixtureInboxEntry,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import {
  buildAgentGroups,
  groupRows,
  isGroupOpen,
  type SidebarAgentsOptions,
  WITHOUT_TAB_GROUP,
} from "./sidebar-agent-groups.ts";
import { collectAgents } from "./sidebar-agents.ts";
import { buildBotRows } from "./sidebar-bot-rows.ts";
import { canFilterComputers, computerFilterMenu, hiddenNeeds } from "./sidebar-filter.ts";
import { buildPlaceRows, type SidebarPlacesInput } from "./sidebar-places.ts";
import {
  isInFront,
  type SidebarFolds,
  type SidebarFront,
  type SidebarRow,
  terminalAgentKey,
  withoutState,
} from "./sidebar-row.ts";

const NO_PAGE = parsePageAddress("");
const NOWHERE: SidebarFront = {
  agent: "",
  space: "space:local:core-fixture:space-1",
  page: NO_PAGE,
};
const NO_FOLDS = { unfolded: new Set<string>(), folded: new Set<string>() };
const at = (terminalId: string, environmentId = "local"): SidebarFront => ({
  ...NOWHERE,
  agent: terminalAgentKey({ environmentId, coreId: "core", terminalId }),
});

const terminal = (
  terminalId: string,
  over: Partial<SidebarTerminalSliceVm> = {},
): SidebarTerminalSliceVm => ({
  coreId: "core",
  terminalId,
  title: terminalId,
  givenName: null,
  programKey: "claude",
  isAgent: true,
  resting: false,
  ...over,
});

const entry = (
  terminalId: string,
  state: InboxEntrySliceVm["state"],
  over: Parameters<typeof makeFixtureInboxEntry>[0] = {},
) => makeFixtureInboxEntry({ terminalId, title: terminalId, state, unread: false, ...over });

const question = (
  botId: string,
  state: InboxEntrySliceVm["state"],
  over: Parameters<typeof makeFixtureInboxEntry>[0] = {},
) =>
  entry(`task of ${botId}`, state, {
    target: { kind: "botConversation", environmentId: "env-local", botId, taskId: "1" },
    ...over,
  });

const inboxOf = (
  entries: InboxEntrySliceVm[],
  approvals: OperationApprovalSliceVm[] = [],
): SidebarInboxSliceVm => makeFixtureSidebarInbox({ entries, approvals });

/** `sigo` (in front) with a worktree, `web`, and a second computer with `api`. */
function makeSpaces(
  terminals: Readonly<Record<string, SidebarTerminalSliceVm[]>> = {},
  remote: { readonly online: boolean } = { online: true },
): SidebarSpacesSliceVm {
  const slice = makeFixtureSidebarSpaces();
  const [self] = slice.computers;
  const [first] = self?.spaces ?? [];
  if (!self || !first) throw new Error("The fixture has no Space");
  const space = (spaceId: string, over: Partial<SidebarSpaceSliceVm>): SidebarSpaceSliceVm => ({
    ...first,
    spaceId,
    terminals: terminals[spaceId] ?? [],
    ...over,
  });
  return {
    ...slice,
    computers: [
      {
        ...self,
        spaces: [
          space("space-1", {}),
          space("space-2", {
            displayName: "keys",
            branch: "fix/keys",
            worktree: { ...first.worktree, nested: true },
            parentSpaceId: "space-1",
          }),
          space("space-3", {
            displayName: "web",
            branch: "develop",
            worktree: { ...first.worktree, isDefaultBranch: false },
            behind: 4,
          }),
        ],
      },
      {
        ...self,
        environmentId: "tokyo",
        name: "vps-tokyo",
        isSelf: false,
        online: remote.online,
        status: remote.online ? "online" : "offline",
        spaces: [space("space-4", { environmentId: "tokyo", displayName: "api" })],
      },
    ],
  };
}

interface GroupsOptions extends SidebarAgentsOptions {
  readonly folds: SidebarFolds;
}

function places(
  spaces: SidebarSpacesSliceVm,
  inbox: SidebarInboxSliceVm,
  over: Partial<SidebarPlacesInput> = {},
) {
  return buildPlaceRows({
    spaces,
    agents: collectAgents({ computers: spaces.computers, inbox, bots: undefined }),
    computerFolds: [],
    machineFolds: [],
    icons: {},
    reconnecting: new Set(),
    verificationCodes: new Map(),
    nowMs: 0,
    noSpace: false,
    ...over,
  });
}

function groups(
  spaces: SidebarSpacesSliceVm,
  inbox: SidebarInboxSliceVm,
  over: Partial<GroupsOptions> = {},
  bots = makeFixtureBotsSlice("populated", "off", false, false, false),
) {
  const { folds = NO_FOLDS, ...options } = over;
  const agents = collectAgents({ computers: spaces.computers, inbox, bots });
  // As the list draws them.
  return buildAgentGroups(agents, { sort: "need", nowMs: 0, ...options }).map((group) => {
    const open = isGroupOpen(group, folds);
    return Object.assign({}, group, {
      open,
      tail: open ? null : group.tail,
      rows: open ? groupRows(group, folds) : [],
    });
  });
}

/** Space rows as they are drawn while `front` is in front. */
const drawnRows = (rows: readonly SidebarRow[], front: SidebarFront) =>
  rows.map((row) => (isInFront(row, front) ? withoutState(row) : row));

const says = (row: SidebarRow) =>
  [
    "  ".repeat(row.level),
    row.lead && `${row.lead} · `,
    row.name,
    row.space?.working ? " (moves)" : "",
    row.state ? ` (${row.state})` : "",
    row.tail ? ` (tail ${row.tail.needs}/${row.tail.working})` : "",
    row.extra && ` [${row.extra}]`,
  ].join("");

test("sidebar places: a Space under its computer, a worktree under its checkout, no agents", () => {
  const spaces = makeSpaces({
    "space-1": [terminal("t1")],
    "space-2": [terminal("t2")],
    "space-3": [terminal("t3"), terminal("t4")],
    "space-4": [terminal("t5")],
  });
  const inbox = inboxOf([
    entry("t1", "Needs you"),
    entry("t2", "In progress"),
    entry("t3", "Needs you"),
    entry("t4", "In progress"),
    entry("t5", "In progress", { environmentId: "tokyo" }),
  ]);
  const rows = places(spaces, inbox);
  // The Space in front has its tabs above, so it says nothing of its own.
  expect(drawnRows(rows, NOWHERE).map(says)).toEqual([
    "This computer",
    "  sigo",
    "    keys (working)",
    "  web (moves) (needs) [develop ↓4]",
    "vps-tokyo (tail 0/1)",
  ]);
  expect(rows.filter((row) => isInFront(row, NOWHERE)).map((row) => row.name)).toEqual(["sigo"]);

  // A page over the work area hides the tabs, so the Space says it again.
  const page = { agent: "", space: "", page: parsePageAddress("/payments/tasks") };
  expect(drawnRows(rows, page).map(says)[1]).toBe("  sigo (needs)");
  expect(rows.some((row) => isInFront(row, page))).toBe(false);
});

test("sidebar places: folds of a person win, and the colors of Spaces stay", () => {
  const spaces = makeSpaces();
  const computerFolds = [
    { environmentId: "tokyo", open: true },
    { environmentId: "local", open: false },
  ];
  const rows = places(spaces, inboxOf([]), { computerFolds });
  expect(rows.map((row) => row.name)).toEqual(["This computer", "vps-tokyo", "api"]);
  // Third of all Spaces, although the first two are folded away.
  expect(rows.at(-1)?.space?.icon.color).toBe("label-teal");
});

test("sidebar places: the own computer has no host name, and agents outside Spaces show their folder", () => {
  const spaces = makeSpaces();
  const [self, ...others] = spaces.computers;
  if (!self) throw new Error("The fixture has no computer");
  const named = { ...spaces, computers: [{ ...self, name: "alexs-MacBook-Pro.local" }, ...others] };
  const [row] = places(named, inboxOf([]));
  expect([row?.name, row?.addLabel]).toEqual(["This computer", "New Space on this computer"]);

  const outside = { spaceName: "", computerName: "alexs-MacBook-Pro.local" };
  const inbox = inboxOf([
    entry("t1", "Done", { ...outside, cwd: "/Users/alex/code/acme-app/" }),
    entry("t2", "Done", { ...outside, cwd: "" }),
  ]);
  const leads = groups(named, inbox).flatMap((group) => group.rows.map((one) => one.lead));
  expect(leads).toEqual(["acme-app", "This computer"]);
});

test("sidebar places: the computer in use keeps its Spaces visible when it goes offline", () => {
  const spaces = { ...makeSpaces({}, { online: false }), activeEnvironmentId: "tokyo" };
  const rows = places(spaces, inboxOf([]));
  expect(rows.map(says)).toEqual(["This computer", "vps-tokyo [Offline]", "  api"]);

  const computerFolds = [{ environmentId: "tokyo", open: false }];
  expect(places(spaces, inboxOf([]), { computerFolds }).map(says)).toEqual([
    "This computer",
    "vps-tokyo [Offline]",
  ]);
});

test("sidebar places: an offline computer waits folded, and opens to what it had", () => {
  const spaces = makeSpaces({}, { online: false });
  const row = places(spaces, inboxOf([])).at(-1);
  expect(row?.name).toBe("vps-tokyo");
  expect([row?.extra, row?.expanded, row?.addLabel]).toEqual(["Offline", false, ""]);

  const computerFolds = [{ environmentId: "tokyo", open: true }];
  const opened = places(spaces, inboxOf([]), { computerFolds }).at(-1);
  expect([opened?.name, opened?.off, opened?.addLabel]).toEqual(["api", true, ""]);
  // A computer without anything on it cannot open.
  const [self, tokyo] = spaces.computers;
  if (!self || !tokyo) throw new Error("The fixture has two computers");
  const bare = { ...spaces, computers: [self, { ...tokyo, spaces: [] }] };
  expect(places(bare, inboxOf([]), { computerFolds }).at(-1)?.expanded).toBe(null);
});

test("sidebar places: only the computer in use is open, until the person opens or folds one", () => {
  const expanded = (
    activeEnvironmentId: string,
    computerFolds: SidebarPlacesInput["computerFolds"],
  ) =>
    places({ ...makeSpaces(), activeEnvironmentId }, inboxOf([]), { computerFolds }).find(
      (row) => row.key === "computer:local",
    )?.expanded;
  expect(expanded("local", [])).toBe(true);
  expect(expanded("tokyo", [])).toBe(false);
  expect(expanded("tokyo", [{ environmentId: "local", open: true }])).toBe(true);
  expect(expanded("local", [{ environmentId: "local", open: false }])).toBe(false);
});

function onMachine(machine: { online: boolean; hasSpace: boolean }): SidebarSpacesSliceVm {
  const slice = makeFixtureSidebarSpaces();
  const [self] = slice.computers;
  const [space] = self?.spaces ?? [];
  if (!self || !space) throw new Error("The fixture has no Space");
  const { online } = machine;
  // The machine numbers its Spaces itself, so this one has the ID of the Space above.
  const training: SidebarSpaceSliceVm = {
    ...space,
    coreId: "gpu",
    displayName: "training",
    machineName: "gpu-box",
    isRemoteMachine: true,
    branch: null,
    online,
    terminals: [],
  };
  const computer: ComputerGroupSliceVm = {
    ...self,
    spaces: machine.hasSpace ? [training, space] : [space],
    remoteMachines: [
      {
        environmentId: self.environmentId,
        id: "gpu",
        name: "gpu-box",
        state: online ? "connected" : "disconnected",
        online,
        freshness: "fresh",
        why: null,
        sinceMs: null,
        host: null,
        terminalCount: 0,
        spaceCount: machine.hasSpace ? 1 : 0,
      },
    ],
  };
  return { ...slice, computers: [computer] };
}

test("sidebar places: a Remote machine has a row, and its Spaces under it", () => {
  const machineFolds = [{ environmentId: "local", machineId: "gpu", open: true }];
  const drawn = (machine: { online: boolean; hasSpace: boolean }) =>
    places(onMachine(machine), inboxOf([]), { machineFolds }).map(
      (row) => `${says(row)}${row.off ? " (off)" : ""}`,
    );
  expect(drawn({ online: true, hasSpace: true })).toEqual([
    "This computer",
    "  sigo",
    "  gpu-box",
    "  training",
  ]);
  expect(drawn({ online: false, hasSpace: true })).toEqual([
    "This computer",
    "  sigo",
    "  gpu-box [Offline] (off)",
    "  training (off)",
  ]);
  // Without a Space it still has its row, where it can be removed.
  expect(drawn({ online: true, hasSpace: false }).length).toBe(3);
});

test("sidebar places: only the Remote machine in use is open, until the person opens or folds it", () => {
  const spaces = onMachine({ online: true, hasSpace: true });
  const expanded = (slice: SidebarSpacesSliceVm, open?: boolean) =>
    places(slice, inboxOf([]), {
      machineFolds: open === undefined ? [] : [{ environmentId: "local", machineId: "gpu", open }],
    }).find((row) => row.key === "machine:local:gpu")?.expanded;
  const inUse = { ...spaces, activeCoreId: "gpu" };
  expect([expanded(spaces), expanded(inUse)]).toEqual([false, true]);
  expect([expanded(spaces, true), expanded(inUse, false)]).toEqual([true, false]);
  expect(expanded(onMachine({ online: true, hasSpace: false }), true)).toBe(null);
});

test("sidebar places: a folded Remote machine shows who waits in it", () => {
  const spaces = onMachine({ online: true, hasSpace: true });
  const [computer] = spaces.computers;
  const [training, sigo] = computer?.spaces ?? [];
  if (!computer || !training || !sigo) throw new Error("The fixture has two Spaces");
  const busy = { ...training, terminals: [terminal("t9", { coreId: "gpu" })] };
  const withAgent = { ...spaces, computers: [{ ...computer, spaces: [busy, sigo] }] };
  const rows = places(withAgent, inboxOf([entry("t9", "Needs you", { coreId: "gpu" })]));
  expect(rows.find((row) => row.key === "machine:local:gpu")?.tail).toEqual({
    needs: 1,
    working: 0,
  });
});

test("sidebar filter: lists one computer, also while it is away, and icons do not change", () => {
  const all = places(makeSpaces(), inboxOf([]), {
    computerFolds: [{ environmentId: "tokyo", open: true }],
  });
  const only = places({ ...makeSpaces(), shownEnvironmentId: "tokyo" }, inboxOf([]));
  expect(only.map((row) => row.name)).toEqual(["vps-tokyo", "api"]);
  expect(only.at(-1)?.space?.icon).toEqual(all.at(-1)?.space?.icon);
  const away = { ...makeSpaces({}, { online: false }), shownEnvironmentId: "tokyo" };
  expect(places(away, inboxOf([])).map((row) => row.name)).toEqual(["vps-tokyo", "api"]);
});

test("sidebar filter: its menu says who waits on the computers that are not listed", () => {
  const spaces = {
    ...makeSpaces({ "space-1": [terminal("t1")], "space-4": [terminal("t4")] }),
    signedIn: true,
    shownEnvironmentId: "local",
  };
  const inbox = inboxOf([
    entry("t1", "Needs you"),
    entry("t4", "Needs you", { environmentId: "tokyo" }),
  ]);
  const agents = collectAgents({ computers: spaces.computers, inbox, bots: undefined });
  const calls: string[] = [];
  const menu = computerFilterMenu(spaces, agents, {
    showComputer: (id) => calls.push(id),
    showAllComputers: () => calls.push("all"),
  });
  const items = menu.flatMap((item) => (item && !("type" in item) ? [item] : []));
  expect(items.map(({ label, checked }) => [label, checked])).toEqual([
    ["All computers", false],
    ["This computer", true],
    ["vps-tokyo (1 needs you)", false],
  ]);
  for (const item of items) item.onSelect?.();
  expect(calls).toEqual(["all", "local", "tokyo"]);
  // Listed, they are in the list itself.
  expect(hiddenNeeds({ ...spaces, shownEnvironmentId: null }, agents)).toEqual([]);
  expect(canFilterComputers({ ...spaces, signedIn: false })).toBe(false);
});

test("sidebar places: the same Space on two cores is two rows, and one of them is selected", () => {
  const spaces = { ...onMachine({ online: true, hasSpace: true }), activeCoreId: "gpu" };
  const rows = places(spaces, inboxOf([]));
  const front = { ...NOWHERE, space: "space:local:gpu:space-1" };
  expect(rows.filter((row) => isInFront(row, front)).map((row) => row.key)).toEqual([front.space]);
  expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
});

test("sidebar places: a computer that cannot make a Space says why on its +", () => {
  const slice = makeSpaces();
  const [self, tokyo] = slice.computers;
  if (!self || !tokyo) throw new Error("The fixture has two computers");
  const addOf = (over: Partial<ComputerGroupSliceVm>) => {
    const spaces = { ...slice, computers: [self, { ...tokyo, ...over }] };
    const row = places(spaces, inboxOf([])).at(-1);
    return [row?.addLabel, row?.addOff];
  };
  expect(addOf({})).toEqual(["New Space on vps-tokyo", false]);
  expect(addOf({ permissions: { ...tokyo.permissions, canCreate: false } })).toEqual([
    "New Space on vps-tokyo (unavailable)",
    true,
  ]);
  expect(addOf({ online: false, status: "offline" })).toEqual(["", false]);
});

test("sidebar agents: the same terminal ID on two computers is two rows, and one is in front", () => {
  const spaces = makeSpaces({ "space-1": [terminal("t7")], "space-4": [terminal("t7")] });
  const inbox = inboxOf([
    entry("t7", "In progress", { title: "Here" }),
    entry("t7", "Needs you", { title: "There", environmentId: "tokyo" }),
  ]);
  const front = at("t7", "tokyo");
  const rows = groups(spaces, inbox).flatMap((one) => one.rows);
  expect(rows.map((row) => [says(row), isInFront(row, front)])).toEqual([
    ["api · There (needs)", true],
    ["sigo · Here (working)", false],
  ]);
  expect(new Set(rows.map((row) => row.key)).size).toBe(2);
});

test("sidebar places: the only computer has no row until it has a Space or something to say", () => {
  const [self, tokyo] = makeSpaces().computers;
  const [machine] = onMachine({ online: false, hasSpace: false }).computers;
  if (!self || !tokyo || !machine) throw new Error("The fixture has two computers");
  const drawn = (computers: ComputerGroupSliceVm[], noSpace = true) =>
    places({ ...makeSpaces(), computers }, inboxOf([]), { noSpace }).map(says);
  const bare = { ...self, spaces: [] };

  expect(drawn([bare])).toEqual([]);
  // While the app starts, its Spaces are only not there yet.
  expect(drawn([bare], false)).toEqual(["This computer"]);
  expect(drawn([{ ...bare, status: "connecting" }])).toEqual(["This computer [Syncing]"]);
  expect(drawn([{ ...bare, status: "offline", online: false }])).toEqual([
    "This computer [Offline]",
  ]);
  expect(drawn([{ ...machine, spaces: [] }])).toEqual(["This computer", "  gpu-box [Offline]"]);
  expect(drawn([bare, { ...tokyo, spaces: [] }])).toEqual(["This computer", "vps-tokyo"]);
});

test("sidebar agents: every agent once, by what needs you, without plain terminals", () => {
  const spaces = makeSpaces({
    "space-1": [
      terminal("t1"),
      terminal("dev", { isAgent: false, programKey: "pnpm" }),
      terminal("t2"),
      terminal("t6"),
    ],
    "space-2": [terminal("t3")],
    "space-3": [terminal("t4"), terminal("t5")],
  });
  const inbox = inboxOf([
    entry("t1", "In progress"),
    entry("t2", "Idle"),
    entry("t3", "Error"),
    entry("t4", "Needs you", { snoozed: true }),
    entry("t5", "Done"),
    entry("t6", "In progress", { pinned: true }),
    question("bot-iris", "Needs you", { spaceName: "Iris" }),
    question("bot-deps", "In progress", { spaceName: "Deps" }),
  ]);
  const listed = groups(spaces, inbox);
  expect(listed.map((group) => [group.label, group.count, group.rows.map(says)])).toEqual([
    ["Pinned", 1, ["sigo · t6 (working)"]],
    ["Needs you", 2, ["sigo · t3 (needs)", "Iris · task of bot-iris (needs)"]],
    ["Done", 1, ["web · t5 (done)"]],
    ["Working", 1, ["sigo · t1 (working)"]],
    ["Snoozed", 1, ["web · t4 (snoozed)"]],
    ["Idle", 1, []],
  ]);

  const bySpace = groups(spaces, inbox, { sort: "space" });
  expect(bySpace.map((group) => [group.label, group.rows.map(says)])).toEqual([
    ["Pinned", ["sigo · t6 (working)"]],
    ["sigo", ["t1 (working)", "t2 (idle)", "t3 (needs)"]],
    ["web", ["t4 (snoozed)", "t5 (done)"]],
    ["Iris", ["task of bot-iris (needs)"]],
  ]);
});

test("sidebar agents: a folded group has the tail, and only a person opens Idle", () => {
  const spaces = makeSpaces({ "space-1": ["t1", "t2", "t3", "t4"].map((id) => terminal(id)) });
  const inbox = inboxOf([
    entry("t1", "Needs you"),
    entry("t2", "In progress"),
    entry("t3", "Needs you", { snoozed: true }),
    entry("t4", "Idle"),
  ]);
  const key = "group:space:local:core-fixture:space-1";
  const folds = { unfolded: new Set<string>(), folded: new Set([key]) };
  const [group] = groups(spaces, inbox, { sort: "space", folds });
  expect([group?.open, group?.count, group?.tail]).toEqual([false, 4, { needs: 1, working: 1 }]);

  const idle = (over: Partial<GroupsOptions>) =>
    groups(spaces, inbox, over).find((one) => one.state === "idle");
  expect(idle({})?.open).toBe(false);
  const opened = { unfolded: new Set(["group:idle"]), folded: new Set<string>() };
  expect(idle({ folds: opened })?.rows.map((row) => row.name)).toEqual(["t4"]);
});

test("sidebar agents: a state shows only while an agent is in it", () => {
  const spaces = makeSpaces({ "space-1": [terminal("t1")] });
  const inbox = inboxOf([entry("t1", "In progress")]);
  const counts = (list: ReturnType<typeof groups>) =>
    list.map((group) => [group.label, group.count, group.tail]);
  expect(counts(groups(spaces, inbox))).toEqual([["Working", 1, null]]);
  expect(counts(groups(spaces, inbox, { sort: "space" }))).toEqual([["sigo", 1, null]]);
  expect(buildAgentGroups([], { sort: "need", nowMs: 0 })).toEqual([]);
});

test("sidebar agents: what a closed tab left over is the last group, folded and not counted", () => {
  const day = 86_400_000;
  const spaces = makeSpaces({ "space-1": [terminal("tab")] });
  const inbox = inboxOf([
    entry("tab", "Idle"),
    entry("idle", "Idle"),
    entry("old", "Done", { since: day }),
    entry("today", "Done", { since: 2 * day }),
    entry("asks", "Needs you"),
    entry("kept", "Idle", { pinned: true }),
  ]);
  const listed = (over: Partial<GroupsOptions> = {}) =>
    groups(spaces, inbox, { nowMs: 2 * day + 1, ...over });
  expect(listed().map((group) => [group.label, group.count])).toEqual([
    ["Pinned", 1],
    ["Needs you", 1],
    ["Done", 1],
    ["Idle", 1],
    ["Without a tab", 2],
  ]);
  expect(listed().at(-1)?.key).toBe(WITHOUT_TAB_GROUP);
  expect(listed().at(-1)?.open).toBe(false);
  expect(listed({ sort: "space" }).at(-1)?.key).toBe(WITHOUT_TAB_GROUP);
});

test("sidebar agents: one is left over only where the tabs are listed", () => {
  const inbox = inboxOf([entry("far", "Idle", { environmentId: "tokyo" })]);
  const labels = (spaces: SidebarSpacesSliceVm) =>
    groups(spaces, inbox).map((group) => group.label);
  expect(labels(makeSpaces({ "space-1": [terminal("t1")] }))).not.toContain("Without a tab");
  expect(labels(makeSpaces({ "space-4": [terminal("t1")] }))).toContain("Without a tab");
});

test("sidebar agents: one whose tab was just closed is not listed", () => {
  const spaces = makeSpaces({ "space-1": [terminal("t1"), terminal("t2")] });
  const inbox = inboxOf([entry("t1", "Idle"), entry("t2", "Idle"), entry("t3", "Idle")]);
  const closing = new Set(["terminal:local:core:t1", "terminal:local:core:t3"]);
  const agents = collectAgents({ computers: spaces.computers, inbox, bots: undefined, closing });
  expect(agents.map((agent) => agent.title)).toEqual(["t2"]);
});

test("sidebar agents: helpers show below their agent, which asks for them, until they are folded", () => {
  const spaces = makeSpaces({ "space-1": [terminal("t1")] });
  const parent = { parentCoreId: "core", parentTerminalId: "t1" };
  const inbox = inboxOf([
    entry("t1", "In progress"),
    entry("h1", "Needs you", parent),
    entry("h2", "In progress", parent),
  ]);
  const rows = (folds = NO_FOLDS) =>
    groups(spaces, inbox, { folds }).flatMap((group) =>
      group.rows.map((row) => [says(row), row.expanded]),
    );
  expect(rows()).toEqual([
    ["sigo · t1 (needs)", true],
    ["      h1 (needs)", null],
    ["      h2 (working)", null],
  ]);
  const folded = new Set(["agent:terminal:local:core:t1"]);
  expect(rows({ ...NO_FOLDS, folded })).toEqual([["sigo · t1 (needs)", false]]);
});

test("sidebar agents: an idle agent works while a helper of it works, and a finished one stays done", () => {
  const spaces = makeSpaces({ "space-1": [terminal("t1"), terminal("t2"), terminal("t3")] });
  const under = (parentTerminalId: string) => ({ parentCoreId: "core", parentTerminalId });
  const inbox = inboxOf([
    entry("t1", "Idle"),
    entry("h1", "Idle", under("t1")),
    entry("h2", "In progress", under("h1")),
    entry("t2", "Done"),
    entry("h3", "In progress", under("t2")),
    entry("t3", "Idle"),
    entry("h4", "Done", under("t3")),
  ]);
  const shown = groups(spaces, inbox).map(({ label, count, families }) => [
    label,
    count,
    families.map(({ row }) => says(row)),
  ]);
  expect(shown).toEqual([
    ["Done", 1, ["sigo · t2 (done)"]],
    ["Working", 1, ["sigo · t1 (working)"]],
    ["Idle", 1, ["sigo · t3 (idle)"]],
  ]);
});

test("sidebar agents: the one that changed last is first in its state, and Spaces keep their order", () => {
  const spaces = makeSpaces({
    "space-1": [terminal("t1"), terminal("t2")],
    "space-3": [terminal("t3"), terminal("t4")],
  });
  const inbox = inboxOf([
    entry("t1", "Idle", { since: 2_000_000_000_000 }),
    entry("t2", "In progress", { since: 1_000_000_000_000 }),
    entry("t3", "Idle", { since: 3_000_000_000_000 }),
    entry("t4", "In progress", { since: 4_000_000_000_000 }),
    entry("left-1", "Idle", { since: 1_000_000_000_000 }),
    entry("left-2", "Idle", { since: 2_000_000_000_000 }),
  ]);
  const names = (sort: "need" | "space") =>
    groups(spaces, inbox, { sort }).map(({ label, families }) => [
      label,
      families.map(({ row }) => row.name),
    ]);
  const left = ["Without a tab", ["left-2", "left-1"]];
  expect(names("need")).toEqual([["Working", ["t4", "t2"]], ["Idle", ["t3", "t1"]], left]);
  expect(names("space")).toEqual([["sigo", ["t1", "t2"]], ["web", ["t3", "t4"]], left]);
});

test("sidebar agents: an operation to approve needs you, once and while it is pending", () => {
  const spaces = makeSpaces({ "space-3": [terminal("t1")] });
  const entries = [entry("t1", "In progress")];
  const pending = inboxOf(entries, [
    makeFixtureApproval({ terminalId: "t1" }),
    makeFixtureApproval({ id: "op-2", terminalId: "t1" }),
  ]);
  const filled = (list: ReturnType<typeof groups>) =>
    list.filter((group) => group.count > 0).map((group) => group.label);
  expect(filled(groups(spaces, pending))).toEqual(["Needs you"]);
  expect(places(spaces, pending).map(says)).toContain("  web (needs) [develop ↓4]");
  const computerFolds = [{ environmentId: "local", open: false }];
  expect(places(spaces, pending, { computerFolds }).map(says)[0]).toBe("This computer (tail 1/0)");
  expect(countNeedsYou(pending)).toBe(1);

  const decided = inboxOf(entries, [makeFixtureApproval({ terminalId: "t1", state: "approved" })]);
  expect(countNeedsYou(decided)).toBe(0);
  expect(filled(groups(spaces, decided))).toEqual(["Working"]);

  // Its agent is in no list, so the approval brings the row.
  const alone = groups(makeSpaces(), inboxOf([], [makeFixtureApproval({ terminalId: "gone" })]));
  expect(alone.flatMap((group) => group.rows.map((row) => row.lead))).toEqual(["This computer"]);
});

test("sidebar Bots: a Bot's row is in front for any of its conversations, and for no other Bot", () => {
  const bots = makeFixtureBotsSlice("populated", "off", false, false, false);
  const [row, other] = buildBotRows(bots, makeSpaces());
  if (row?.target.kind !== "bot" || other?.target.kind !== "bot") {
    throw new Error("The fixture has two Bots");
  }
  const { route } = row.target.bot;
  const front = (shown: string): SidebarFront => ({
    agent: "",
    space: "",
    page: parsePageAddress(shown),
  });
  expect(isInFront(row, front(route))).toBe(true);
  expect(isInFront(row, front(`${route}?conversation=side_1`))).toBe(true);
  expect(isInFront(row, front(`${route}?conversation=new`))).toBe(true);
  expect(isInFront(other, front(`${route}?conversation=side_1`))).toBe(false);
  // Another Bot whose route only begins the same way.
  expect(isInFront(row, front(`${route}2`))).toBe(false);
  expect(isInFront(row, front(""))).toBe(false);
});

test("sidebar Bots: a row ends with what the Bot does, and with nothing while it rests or cannot run", () => {
  const { activeBots, ...slice } = makeFixtureBotsSlice("populated", "off", false, false, false);
  const [bot] = activeBots;
  if (!bot) throw new Error("The fixture has a Bot");
  const stateOf = (change: Partial<typeof bot>) => {
    const rest = { needsYouCount: 0, inProgressCount: 0, unread: false };
    const [row] = buildBotRows(
      { ...slice, activeBots: [{ ...bot, ...rest, ...change }], pausedBots: [] },
      makeSpaces(),
    );
    return row?.state;
  };
  expect(stateOf({})).toBe(null);
  expect(stateOf({ inProgressCount: 1, unread: true })).toBe("working");
  expect(stateOf({ needsYouCount: 1, inProgressCount: 1 })).toBe("needs");
  expect(stateOf({ unread: true })).toBe("done");
  expect(stateOf({ inProgressCount: 1, paused: true })).toBe(null);
  expect(stateOf({ inProgressCount: 1, offlineComputerName: "Mac mini" })).toBe(null);
});

test("sidebar agents: what cannot be reached is idle, and a Bot that rests is left out", () => {
  const spaces = makeSpaces({ "space-4": [terminal("t5")] }, { online: false });
  const inbox = inboxOf([
    entry("t5", "Needs you", { environmentId: "tokyo", computerOffline: true }),
    question("bot-pr", "In progress", { spaceName: "PR acceptance" }),
  ]);
  const bots = makeFixtureBotsSlice("localOffline", "off", false, false, false);
  const listed = groups(spaces, inbox, {}, bots);
  expect(listed.map((group) => [group.label, group.count, group.tail])).toEqual([
    ["Idle", 1, null],
  ]);
  expect(countNeedsYou(inbox)).toBe(0);
  expect(buildBotRows(bots, makeSpaces()).some((row) => row.extra === "Offline")).toBe(true);
  expect(buildBotRows(bots, makeSpaces()).every((row) => row.state === null)).toBe(true);
});
