import { expect, test } from "nsh/test";
import type { SidebarSpaceSliceVm } from "sigo-native";

import { makeFixtureInboxEntry, makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import type { DesktopMenuEntry } from "../ui/index.ts";
import { closeQuestion, deleteQuestion, removeWorktreeQuestion } from "./end-questions.ts";
import { nativeSidebarActions, type SidebarActions } from "./sidebar-actions.ts";
import { agentGroupMenu, agentMenu, agentsMenu, machineMenu, spaceMenu } from "./sidebar-menus.ts";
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

test("sidebar menus: an agent is deleted from its menu, what a Bot works on is not", () => {
  const options = { onRename: NOTHING, onDelete: NOTHING };
  const own = says(agentMenu(agent("t1"), nativeSidebarActions, options));
  expect(own[0]).toBe("Rename");
  expect(own.slice(-2)).toEqual(["-", "Delete…"]);
  // Outside the Spaces there is no pane that could keep a name.
  const loose = agent("t2", { placed: false, entry: null });
  expect(says(agentMenu(loose, nativeSidebarActions, options))).toEqual(["-", "Delete…"]);
  const ofBot = agent("t3", { coreId: "bot:bot-iris", placed: false });
  expect(says(agentMenu(ofBot, nativeSidebarActions, options))).not.toContain("Delete…");
});

test("sidebar menus: Done and Idle are read and deleted together, the other groups are not", () => {
  const marked: string[] = [];
  let deleting: readonly SidebarAgentTarget[] = [];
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
    deleting = agents;
  });
  // The one of a Bot and the one out of reach stay.
  expect(says(menu)).toEqual(["Mark all as read", "-", "Delete all 2…"]);
  pick(menu, "Mark all as read");
  pick(menu, "Delete all 2…");
  expect(marked).toEqual(["t1 read"]);
  expect(deleting.map((one) => one.terminalId)).toEqual(["t1", "t2"]);
  for (const state of ["needs", "working", "snoozed", null] as const) {
    expect(agentGroupMenu({ state, members }, actions, NOTHING)).toEqual([]);
  }
});

test("sidebar menus: a row of several agents means those it is not true of yet", () => {
  const marked: string[] = [];
  const actions: SidebarActions = {
    ...nativeSidebarActions,
    markAgent: (_, terminalId, mark) => void marked.push(`${terminalId} ${mark}`),
  };
  const read = { unread: false, pinned: true };
  const agents = [
    agent("t1", { entry: makeFixtureInboxEntry({ terminalId: "t1", ...read }) }),
    agent("t2", { entry: makeFixtureInboxEntry({ terminalId: "t2", unread: false }) }),
  ];
  const menu = agentsMenu(agents, actions, () => void marked.push("delete"));
  expect(says(menu)).toEqual(["Pin", "(Mark as read)", "Remind in 1 hour", "-", "Delete 2…"]);
  pick(menu, "Pin");
  pick(menu, "Remind in 1 hour");
  pick(menu, "Delete 2…");
  expect(marked).toEqual(["t2 pin", "t1 snooze", "t2 snooze", "delete"]);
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
  const agents = [true, false, false].map((working, n) => ({ name: `Agent ${n}`, working }));
  const one = deleteQuestion(agents.slice(0, 1), end);
  expect([one.title, one.action]).toEqual(["Delete Agent 0?", "Delete agent"]);
  expect(one.description).toBe(
    "It is still working. What it shows is lost, and the files it changed stay.",
  );
  const many = deleteQuestion(agents, end);
  expect([many.title, many.action]).toEqual(["Delete 3 agents?", "Delete 3 agents"]);
  expect(many.description).toBe(
    "1 of them is still working. What they show is lost, and the files they changed stay.",
  );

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

test("sidebar menus: closing names the agent it would end", () => {
  const asks = (working: string[], waiting: string[], kind = "tab", name = "") => {
    const { title, description, action } = closeQuestion(
      { seq: 1, kind, name, working, waiting },
      async () => undefined,
    );
    return [title, description, action];
  };
  expect(asks(["Fix login"], [])).toEqual([
    "Close this tab?",
    "Fix login is still working. Closing ends it.",
    "Close tab",
  ]);
  expect(asks([], ["Fix login"], "pane")[1]).toBe("Fix login waits for you. Closing ends it.");
  expect(asks(["a", "b"], ["c"], "space", "sigo")).toEqual([
    "Close sigo?",
    "2 agents are still working and 1 agent waits for you. Closing ends them.",
    "Close Space",
  ]);
});

test("sidebar menus: a picked icon wins over the one of the turn", () => {
  const picked = { color: "label-gray", shape: "ring" } as const;
  expect(spaceIconOf({ "space:local:a": picked }, "space:local:a", 1)).toEqual(picked);
  expect(spaceIconOf({}, "space:local:b", 4)).toEqual({
    color: "label-violet",
    shape: "bottom-left",
  });
});
