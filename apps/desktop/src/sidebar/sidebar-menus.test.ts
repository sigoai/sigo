import { expect, test } from "nsh/test";
import type { SidebarSpaceSliceVm } from "sigo-native";

import { makeFixtureInboxEntry, makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import type { DesktopMenuEntry } from "../ui/index.ts";
import { endQuestion, removeWorktreeQuestion } from "./end-questions.ts";
import { nativeSidebarActions, type SidebarActions } from "./sidebar-actions.ts";
import { agentGroupMenu, agentMenu, machineMenu, spaceMenu } from "./sidebar-menus.ts";
import type { SidebarAgentTarget } from "./sidebar-row.ts";
import { spaceIconOf } from "./space-icons.ts";

const NOTHING = () => undefined;
const HOUR = 3_600_000;

/** A row as a person reads it: `-` is a line, `()` is off. */
const says = (entries: readonly DesktopMenuEntry[]) =>
  entries.flatMap((entry) => {
    if (!entry) return [];
    if ("type" in entry && entry.type === "separator") return ["-"];
    const label = "label" in entry ? (entry.label ?? "") : "";
    return ["disabled" in entry && entry.disabled ? `(${label})` : label];
  });
const pick = (entries: readonly DesktopMenuEntry[], label: string) => {
  const found = entries.find((entry) => entry && "label" in entry && entry.label === label);
  if (found && "onSelect" in found) found.onSelect?.();
};

const slice = makeFixtureSidebarSpaces();
const computer = slice.computers.find((one) => one.isSelf) ?? slice.computers[0];
const first = computer?.spaces[0];
if (!computer || !first) throw new Error("The fixture has no Space");

const agent = (terminalId: string, over: Partial<SidebarAgentTarget> = {}): SidebarAgentTarget => ({
  environmentId: "local",
  coreId: "core",
  terminalId,
  entry: makeFixtureInboxEntry({ terminalId, unread: false }),
  placed: true,
  ...over,
});

test("sidebar menus: a Space can change its icon and close, and a worktree can be removed", () => {
  let closed = 0;
  const actions = nativeSidebarActions;
  const options = {
    nowMs: 0,
    onRename: NOTHING,
    onIcon: NOTHING,
    onClose: () => {
      closed += 1;
    },
    onRemoveWorktree: NOTHING,
  };
  const checkout: SidebarSpaceSliceVm = {
    ...first,
    spaceId: "web",
    displayName: "edgex-web",
    checkoutPath: "/repo/web",
    branch: "main",
    behind: null,
  };
  const menu = spaceMenu({ kind: "space", computer, space: checkout }, actions, options);
  expect(says(menu)).toEqual([
    "Rename",
    "Icon…",
    "Open in Finder",
    "Copy path",
    "-",
    "New worktree…",
    "Open worktree…",
    "-",
    "Close Space",
    "-",
    "(main)",
  ]);
  pick(menu, "Close Space");
  expect(closed).toBe(1);

  const worktree = {
    ...checkout,
    spaceId: "pay",
    linked: true,
    nested: true,
    parentSpaceId: "web",
    branch: "fix/pay",
  };
  const withBoth = { ...computer, spaces: [checkout, worktree] };
  expect(
    says(
      spaceMenu({ kind: "space", computer: withBoth, space: worktree }, actions, {
        ...options,
        onIcon: null,
      }),
    ),
  ).toEqual([
    "Rename",
    "Open in Finder",
    "Copy path",
    "-",
    "Close Space",
    "Remove worktree…",
    "-",
    "(Worktree of edgex-web)",
  ]);

  const away = { ...withBoth, isSelf: false, online: false, lastSeenAtMs: 0 };
  const offline = spaceMenu({ kind: "space", computer: away, space: worktree }, actions, options);
  expect(says(offline)).toEqual([
    "(Rename)",
    "Icon…",
    "Copy path",
    "-",
    "(Close Space)",
    "(Remove worktree…)",
    "-",
    "(Offline)",
  ]);
});

test("sidebar menus: an agent ends from its menu, what a Bot works on does not", () => {
  const options = { onRename: NOTHING, onEnd: NOTHING };
  const own = says(agentMenu(agent("t1"), nativeSidebarActions, options));
  expect(own[0]).toBe("Rename");
  expect(own.slice(-2)).toEqual(["-", "End…"]);
  // Outside the Spaces there is no pane that could keep a name.
  const loose = agent("t2", { placed: false, entry: null });
  expect(says(agentMenu(loose, nativeSidebarActions, options))).toEqual(["-", "End…"]);
  const ofBot = agent("t3", { coreId: "bot:bot-iris", placed: false });
  expect(says(agentMenu(ofBot, nativeSidebarActions, options))).not.toContain("End…");
});

test("sidebar menus: Done and Idle are read and ended together, the other groups are not", () => {
  const marked: string[] = [];
  let ending: readonly SidebarAgentTarget[] = [];
  const actions: SidebarActions = {
    ...nativeSidebarActions,
    markAgent: (_, terminalId, mark) => void marked.push(`${terminalId} ${mark}`),
  };
  const members = [
    agent("t1", { entry: makeFixtureInboxEntry({ terminalId: "t1", unread: true }) }),
    agent("t2"),
    agent("t3", { coreId: "bot:bot-iris" }),
    agent("t4", {
      entry: makeFixtureInboxEntry({ terminalId: "t4", unread: false, computerOffline: true }),
    }),
  ];
  const menu = agentGroupMenu({ state: "done", members }, actions, (agents) => {
    ending = agents;
  });
  // The one of a Bot and the one out of reach stay.
  expect(says(menu)).toEqual(["Mark all as read", "-", "End all 2…"]);
  pick(menu, "Mark all as read");
  pick(menu, "End all 2…");
  expect(marked).toEqual(["t1 read"]);
  expect(ending.map((one) => one.terminalId)).toEqual(["t1", "t2"]);
  for (const state of ["needs", "working", "snoozed", null] as const) {
    expect(agentGroupMenu({ state, members }, actions, NOTHING)).toEqual([]);
  }
});

test("sidebar menus: a remote machine out of reach says why and can be tried again or removed", () => {
  const options = { nowMs: 2 * HOUR, onReconnect: NOTHING, onRemove: NOTHING };
  const machine = {
    environmentId: "local",
    id: "build-box",
    name: "build-box",
    state: "offline",
    why: "cannot reach box: ssh: connect to host box port 22: Operation timed out",
    sinceMs: HOUR,
    host: null,
    online: false,
    freshness: "live",
    terminalCount: 0,
  };
  expect(says(machineMenu({ kind: "machine", machine }, nativeSidebarActions, options))).toEqual([
    "Reconnect",
    "(New Space)",
    "-",
    "Remove…",
    "-",
    "(Operation timed out. Offline 1h)",
  ]);
  const online = { ...machine, online: true };
  expect(
    says(machineMenu({ kind: "machine", machine: online }, nativeSidebarActions, options)),
  ).toEqual(["New Space", "-", "Remove…"]);
});

test("sidebar menus: a question says what is lost and what stays", () => {
  const end = async () => undefined;
  const one = endQuestion({ noun: "agent", count: 1, name: "Review MR 769" }, end);
  expect([one.title, one.action]).toEqual(["End Review MR 769?", "End agent"]);
  const many = endQuestion({ noun: "agent", count: 3, name: "One of them" }, end);
  expect([many.title, many.action]).toEqual(["End 3 agents?", "End 3 agents"]);
  expect(endQuestion({ noun: "terminal", count: 1 }, end).title).toBe("End the terminal?");

  const says3 = (branch: string, changedFiles: number, terminals: number) =>
    removeWorktreeQuestion(
      { name: "pay", path: "/repo/web-pay", branch, changedFiles, terminals },
      end,
    ).description;
  expect(says3("fix/pay", 0, 0)).toBe(
    "This deletes the folder web-pay, and the branch fix/pay stays.",
  );
  expect(says3("fix/pay", 3, 1)).toBe(
    "This deletes the folder web-pay, 3 files with changes that are not committed and 1 terminal, and the branch fix/pay stays.",
  );
  // Without a branch nothing keeps its commits, so nothing is promised.
  expect(says3("", 1, 0)).toBe(
    "This deletes the folder web-pay and 1 file with changes that are not committed.",
  );
});

test("sidebar menus: a picked icon wins over the one of the turn", () => {
  const picked = { color: "label-gray", shape: "ring" } as const;
  expect(spaceIconOf({ "space:local:a": picked }, "space:local:a", 1)).toEqual(picked);
  expect(spaceIconOf({}, "space:local:b", 4)).toEqual({
    color: "label-violet",
    shape: "bottom-left",
  });
});
