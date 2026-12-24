import { expect, test } from "nsh/test";
import type {
  InboxEntrySliceVm,
  OperationApprovalSliceVm,
  SidebarInboxSliceVm,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
  SidebarTerminalSliceVm,
} from "sigo-native";

import {
  makeFixtureInboxEntry,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import {
  buildAgentGroups,
  type SidebarAgentsOptions,
  WITHOUT_TAB_GROUP,
} from "./sidebar-agent-groups.ts";
import { collectAgents, countNeedsYou } from "./sidebar-agents.ts";
import { buildBotRows } from "./sidebar-bot-rows.ts";
import { buildPlaceRows, type SidebarPlacesInput } from "./sidebar-places.ts";
import type { SidebarCurrent, SidebarRow } from "./sidebar-row.ts";

const NOWHERE: SidebarCurrent = { work: true, route: "", terminalId: "" };
const NO_FOLDS = { unfolded: new Set<string>(), folded: new Set<string>() };
const at = (terminalId: string): SidebarCurrent => ({ ...NOWHERE, terminalId });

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

const entry = (terminalId: string, state: string, over: Partial<InboxEntrySliceVm> = {}) =>
  makeFixtureInboxEntry({ terminalId, title: terminalId, state, unread: false, ...over });

const inboxOf = (
  entries: InboxEntrySliceVm[],
  approvals: OperationApprovalSliceVm[] = [],
): SidebarInboxSliceVm => ({ ...makeFixtureSidebarInbox(), entries, approvals });

const approval = (over: Partial<OperationApprovalSliceVm>): OperationApprovalSliceVm => ({
  id: "op-1",
  origin: "agent",
  agent: "codex",
  environmentId: "local",
  computerName: "This computer",
  computerOffline: false,
  coreId: "core",
  terminalId: "t1",
  action: "publish",
  target: "",
  createdAt: 1,
  expiresAt: 2,
  state: "pending",
  decidedBy: null,
  explainer: null,
  ...over,
});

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
    active: false,
    terminals: terminals[spaceId] ?? [],
    ...over,
  });
  return {
    ...slice,
    computers: [
      {
        ...self,
        spaces: [
          space("space-1", { active: true }),
          space("space-2", {
            displayName: "keys",
            branch: "fix/keys",
            nested: true,
            parentSpaceId: "space-1",
          }),
          space("space-3", {
            displayName: "web",
            branch: "develop",
            isDefaultBranch: false,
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

function places(
  spaces: SidebarSpacesSliceVm,
  inbox: SidebarInboxSliceVm,
  over: Partial<SidebarPlacesInput> = {},
) {
  return buildPlaceRows({
    spaces,
    agents: collectAgents({ spaces, inbox, bots: undefined }),
    current: NOWHERE,
    folds: NO_FOLDS,
    icons: {},
    reconnecting: new Set(),
    verificationCodes: new Map(),
    nowMs: 0,
    ...over,
  });
}

function groups(
  spaces: SidebarSpacesSliceVm,
  inbox: SidebarInboxSliceVm,
  over: Partial<SidebarAgentsOptions> = {},
  bots = makeFixtureBotsSlice("populated", "off", false, false, false),
) {
  return buildAgentGroups(collectAgents({ spaces, inbox, bots }), {
    sort: "need",
    current: NOWHERE,
    folds: NO_FOLDS,
    nowMs: 0,
    ...over,
  });
}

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
  expect(rows.map(says)).toEqual([
    "This computer",
    "  sigo",
    "    keys (working)",
    "  web (moves) (needs) [develop ↓4]",
    "vps-tokyo (tail 0/1)",
  ]);
  expect(rows.filter((row) => row.selected).map((row) => row.name)).toEqual(["sigo"]);

  // A page over the work area hides the tabs, so the Space says it again.
  const page = { work: false, route: "/?bots=x", terminalId: "t1" };
  const behind = places(spaces, inbox, { current: page });
  expect(behind.map(says)[1]).toBe("  sigo (needs)");
  expect(behind.some((row) => row.selected)).toBe(false);
});

test("sidebar places: folds of a person win, and the colors of Spaces stay", () => {
  const spaces = makeSpaces();
  const folds = { unfolded: new Set(["computer:tokyo"]), folded: new Set(["computer:local"]) };
  const rows = places(spaces, inboxOf([]), { folds });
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

test("sidebar places: an offline computer is folded and has no button", () => {
  const folds = { unfolded: new Set(["computer:tokyo"]), folded: new Set<string>() };
  const row = places(makeSpaces({}, { online: false }), inboxOf([]), { folds }).at(-1);
  expect(row?.name).toBe("vps-tokyo");
  expect([row?.extra, row?.expanded, row?.addLabel]).toEqual(["Offline", null, ""]);
});

test("sidebar places: a computer without a Space offers one", () => {
  const slice = makeSpaces();
  const spaces = {
    ...slice,
    computers: slice.computers.map((computer) => Object.assign(computer, { spaces: [] })),
  };
  expect(places(spaces, inboxOf([])).map((row) => row.target.kind)).toEqual([
    "computer",
    "newSpace",
    "computer",
  ]);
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
    entry("bot:bot-iris:1", "Needs you", { coreId: "bot:bot-iris", spaceName: "Iris" }),
    entry("bot:bot-deps:1", "In progress", { coreId: "bot:bot-deps", spaceName: "Deps" }),
  ]);
  const listed = groups(spaces, inbox);
  expect(listed.map((group) => [group.label, group.count, group.rows.map(says)])).toEqual([
    ["Pinned", 1, ["sigo · t6 (working)"]],
    ["Needs you", 2, ["sigo · t3 (needs)", "Iris · bot:bot-iris:1 (needs)"]],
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
    ["Iris", ["bot:bot-iris:1 (needs)"]],
  ]);
});

test("sidebar agents: a folded group has the tail, and Idle opens for the agent in front", () => {
  const spaces = makeSpaces({ "space-1": ["t1", "t2", "t3", "t4"].map((id) => terminal(id)) });
  const inbox = inboxOf([
    entry("t1", "Needs you"),
    entry("t2", "In progress"),
    entry("t3", "Needs you", { snoozed: true }),
    entry("t4", "Idle"),
  ]);
  const key = "group:space:local:space-1";
  const folds = { unfolded: new Set<string>(), folded: new Set([key]) };
  const [group] = groups(spaces, inbox, { sort: "space", folds });
  expect([group?.open, group?.count, group?.tail]).toEqual([false, 4, { needs: 1, working: 1 }]);

  const idle = (over: Partial<SidebarAgentsOptions>) =>
    groups(spaces, inbox, over).find((one) => one.state === "idle");
  expect(idle({})?.open).toBe(false);
  expect(idle({ current: at("t4") })?.rows.map((row) => row.selected)).toEqual([true]);
  const shut = { unfolded: new Set<string>(), folded: new Set(["group:idle"]) };
  expect(idle({ current: at("t4"), folds: shut })?.open).toBe(false);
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
  const listed = (over: Partial<SidebarAgentsOptions> = {}) =>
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
  // The one in front is never out of sight.
  expect(listed({ current: at("idle") }).at(-1)?.open).toBe(true);
});

test("sidebar agents: one whose tab was just closed is not listed", () => {
  const spaces = makeSpaces({ "space-1": [terminal("t1"), terminal("t2")] });
  const inbox = inboxOf([entry("t1", "Idle"), entry("t2", "Idle"), entry("t3", "Idle")]);
  const closing = new Set(["core:t1", "core:t3"]);
  const agents = collectAgents({ spaces, inbox, bots: undefined, closing });
  expect(agents.map((agent) => agent.target.terminalId)).toEqual(["t2"]);
});

test("sidebar agents: helpers show below the open agent, which asks for them", () => {
  const spaces = makeSpaces({ "space-1": [terminal("t1")] });
  const parent = { parentCoreId: "core", parentTerminalId: "t1" };
  const inbox = inboxOf([
    entry("t1", "In progress"),
    entry("h1", "Needs you", parent),
    entry("h2", "In progress", parent),
  ]);
  const rows = (current: SidebarCurrent) =>
    groups(spaces, inbox, { current }).flatMap((group) => group.rows.map(says));
  expect(rows(NOWHERE)).toEqual(["sigo · t1 (needs)"]);
  const open = ["sigo · t1 (needs)", "      h1 (needs)", "      h2 (working)"];
  expect(rows(at("t1"))).toEqual(open);
  expect(rows(at("h2"))).toEqual(open);
});

test("sidebar agents: an operation to approve needs you, once and while it is pending", () => {
  const spaces = makeSpaces({ "space-3": [terminal("t1")] });
  const entries = [entry("t1", "In progress")];
  const pending = inboxOf(entries, [approval({}), approval({ id: "op-2" })]);
  expect(groups(spaces, pending).map((group) => group.label)).toEqual(["Needs you"]);
  expect(places(spaces, pending).map(says)).toContain("  web (needs) [develop ↓4]");
  const folds = { unfolded: new Set<string>(), folded: new Set(["computer:local"]) };
  expect(places(spaces, pending, { folds }).map(says)[0]).toBe("This computer (tail 1/0)");
  expect(countNeedsYou(pending)).toBe(1);

  const decided = inboxOf(entries, [approval({ state: "approved" })]);
  expect(countNeedsYou(decided)).toBe(0);
  expect(groups(spaces, decided).map((group) => group.label)).toEqual(["Working"]);

  // Its agent is in no list, so the approval brings the row.
  const alone = groups(makeSpaces(), inboxOf([], [approval({ terminalId: "gone" })]));
  expect(alone.flatMap((group) => group.rows.map((row) => row.lead))).toEqual(["This computer"]);
});

test("sidebar agents: what cannot be reached is idle, and a Bot that rests is left out", () => {
  const spaces = makeSpaces({ "space-4": [terminal("t5")] }, { online: false });
  const inbox = inboxOf([
    entry("t5", "Needs you", { environmentId: "tokyo", computerOffline: true }),
    entry("bot:bot-pr:1", "In progress", { coreId: "bot:bot-pr", spaceName: "PR acceptance" }),
  ]);
  const bots = makeFixtureBotsSlice("localOffline", "off", false, false, false);
  const listed = groups(spaces, inbox, {}, bots);
  expect(listed.map((group) => [group.label, group.count, group.tail])).toEqual([
    ["Idle", 1, null],
  ]);
  expect(countNeedsYou(inbox)).toBe(0);
  expect(buildBotRows(bots, NOWHERE).some((row) => row.extra === "Offline")).toBe(true);
  expect(buildBotRows(bots, NOWHERE).every((row) => row.state === null)).toBe(true);
});
