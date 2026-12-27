import { expect, test } from "nsh/test";
import type {
  ComputerGroupSliceVm,
  RemoteMachineGroupSliceVm,
  SidebarSpaceSliceVm,
} from "sigo-native";

import { makeFixtureInboxEntry, makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import type { DesktopMenuEntry } from "../ui/index.ts";
import { closeQuestion, deleteQuestion, removeWorktreeQuestion } from "./end-questions.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import { agentGroupMenu, agentMenu, agentsMenu } from "./sidebar-agent-menus.ts";
import {
  computerMenu,
  createInSpaceMenu,
  createPlaceMenu,
  machineMenu,
  spaceMenu,
} from "./sidebar-menus.ts";
import type { SidebarAgentTarget } from "./sidebar-row.ts";
import { spaceIconOf } from "./space-icons.ts";
import { resolveSpacePath } from "./space-path.ts";

const NOW_MS = 1_750_000_000_000;
const [local] = makeFixtureSidebarSpaces().computers as [ComputerGroupSliceVm];
const [git] = local.spaces as [SidebarSpaceSliceVm];
const notGit = { ...git, spaceId: "space-notes", branch: null, checkoutPath: null };
const other = { ...local, environmentId: "tokyo", name: "vps-tokyo", isSelf: false };
const off = { status: "offline" as const, online: false, lastSeenAtMs: NOW_MS - 12 * 60_000 };

function recordingActions() {
  const calls: unknown[][] = [];
  const actions = new Proxy({} as SidebarActions, {
    get:
      (_, name) =>
      (...args: unknown[]) =>
        calls.push([name, ...args]),
  });
  return { calls, actions };
}

/** Each visible row as its label, with `(off)` after a row that cannot be used. */
function rows(entries: readonly DesktopMenuEntry[]): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    if ("type" in entry) out.push("---");
    else out.push(entry.disabled ? `${entry.label} (off)` : (entry.label ?? ""));
  }
  return out;
}

const computerRows = (computer: ComputerGroupSliceVm) =>
  rows(
    computerMenu({ kind: "computer", computer }, recordingActions().actions, {
      serviceOrigin: "https://sigo.test",
      nowMs: NOW_MS,
      shownAlone: null,
    }),
  );
const spaceTarget = (space: SidebarSpaceSliceVm, computer: ComputerGroupSliceVm) => ({
  kind: "space" as const,
  computer,
  space,
});
const NOTHING = () => undefined;
const spaceOptions = {
  onRename: NOTHING,
  onIcon: null,
  onClose: NOTHING,
  onRemoveWorktree: NOTHING,
};
const spaceRows = (space: SidebarSpaceSliceVm, computer: ComputerGroupSliceVm) =>
  rows(spaceMenu(spaceTarget(space, computer), recordingActions().actions, spaceOptions));

function pick(entries: readonly DesktopMenuEntry[], label: string) {
  for (const entry of entries) {
    if (entry && "onSelect" in entry && entry.label === label) entry.onSelect?.();
  }
}

const agent = (terminalId: string, over: Partial<SidebarAgentTarget> = {}): SidebarAgentTarget => {
  const entry = makeFixtureInboxEntry({ terminalId, unread: false });
  return { target: entry.target, entry, placed: true, ...over };
};
const ofBot = (taskId: string): SidebarAgentTarget => {
  const target = {
    kind: "botConversation",
    environmentId: "local",
    botId: "iris",
    taskId,
  } as const;
  return { target, entry: makeFixtureInboxEntry({ target }), placed: false };
};

test("a computer menu: this computer, another online, offline, and not reachable", () => {
  expect(computerRows(local)).toEqual([
    "New Space",
    "---",
    "Show in My computers",
    "Computer settings…",
  ]);
  expect(computerRows(other)).toEqual(["New Space", "---", "Show in My computers"]);
  expect(computerRows({ ...other, ...off })).toEqual([
    "New Space (offline) (off)",
    "---",
    "Show in My computers",
    "---",
    "Offline 12 min (off)",
  ]);
  expect(computerRows({ ...other, status: "refused", online: false })).toEqual([
    "New Space (unable to access) (off)",
    "---",
    "Show in My computers",
  ]);
});

test("a computer that cannot work with this version says which side to update", () => {
  const { calls, actions } = recordingActions();
  const menuOf = (status: ComputerGroupSliceVm["status"]) =>
    computerMenu(
      {
        kind: "computer",
        computer: {
          ...other,
          status,
          online: false,
          permissions: { ...other.permissions, canCreate: false },
        },
      },
      actions,
      { serviceOrigin: "", nowMs: NOW_MS, shownAlone: null },
    );
  expect(rows(menuOf("update_computer"))).toEqual([
    "Try again",
    "---",
    "New Space (needs an update) (off)",
    "---",
    "---",
    "Update Sigo on vps-tokyo (off)",
  ]);
  const app = menuOf("update_app");
  expect(rows(app)).toEqual([
    "Update Sigo…",
    "Try again",
    "---",
    "New Space (update Sigo first) (off)",
    "---",
    "---",
    "vps-tokyo has a newer Sigo. Update Sigo on this computer (off)",
  ]);
  for (const entry of app) if (entry && "onSelect" in entry) entry.onSelect?.();
  expect(calls).toEqual([
    ["openSettings", "general"],
    ["retryComputer", "tokyo"],
  ]);
});

test("a Space menu: Git, behind remote, not Git, and this computer offline", () => {
  const usable = [
    "Reveal in Finder",
    "Rename",
    "Copy path",
    "---",
    "New worktree…",
    "Open worktree…",
    "---",
    "Close Space",
    "---",
  ];
  expect(spaceRows(git, local)).toEqual([...usable, "main (off)"]);
  expect(spaceRows({ ...git, behind: 3 }, local)).toEqual([
    ...usable,
    "main · 3 commits behind remote (off)",
  ]);
  expect(spaceRows(notGit, local)).toEqual([
    "Reveal in Finder",
    "Rename",
    "Copy path",
    "---",
    "New worktree… (not a Git repository) (off)",
    "Open worktree… (not a Git repository) (off)",
    "---",
    "Close Space",
  ]);
  expect(spaceRows(git, { ...local, ...off })).toEqual([
    "Reveal in Finder",
    "Rename (offline) (off)",
    "Copy path",
    "---",
    "New worktree… (offline) (off)",
    "Open worktree… (offline) (off)",
    "---",
    "Close Space (offline) (off)",
    "---",
    "main (off)",
  ]);
});

test("a Space on another computer has no Finder and says how far behind it is", () => {
  expect(spaceRows({ ...git, behind: 1 }, other)).toEqual([
    "Rename",
    "Copy path",
    "---",
    "New worktree…",
    "Open worktree…",
    "---",
    "Close Space",
    "---",
    "main · 1 commit behind remote (off)",
  ]);
  expect(spaceRows(git, { ...other, ...off })).toEqual([
    "Rename (offline) (off)",
    "Copy path",
    "---",
    "New worktree… (offline) (off)",
    "Open worktree… (offline) (off)",
    "---",
    "Close Space (offline) (off)",
    "---",
    "main (off)",
  ]);
});

test("a Space of a Remote machine has no Finder, and says why it has no worktree actions", () => {
  const remote = { ...git, isRemoteMachine: true, machineName: "gpu-box" };
  expect(spaceRows(remote, local)).toEqual([
    "Rename",
    "Copy path",
    "---",
    "New worktree… (not available on a Remote machine) (off)",
    "Open worktree… (not available on a Remote machine) (off)",
    "---",
    "Close Space",
    "---",
    "main (off)",
  ]);
  // The computer is online, the Remote machine is not.
  expect(spaceRows({ ...remote, online: false }, local)).toContain("Rename (offline) (off)");
});

test("a Space can change its icon and close, and a worktree can be removed", () => {
  const { actions } = recordingActions();
  let closed = 0;
  const options = { ...spaceOptions, onIcon: NOTHING, onClose: () => (closed += 1) };
  const menu = spaceMenu(spaceTarget(git, local), actions, options);
  expect(rows(menu).slice(0, 3)).toEqual(["Reveal in Finder", "Rename", "Icon…"]);
  pick(menu, "Close Space");
  expect(closed).toBe(1);

  const worktree = {
    ...git,
    spaceId: "pay",
    worktree: { ...git.worktree, linked: true, nested: true },
    parentSpaceId: git.spaceId,
    branch: "fix/pay",
  };
  const withBoth = { ...local, spaces: [git, worktree] };
  expect(spaceRows(worktree, withBoth)).toEqual([
    "Reveal in Finder",
    "Rename",
    "Copy path",
    "---",
    "Close Space",
    "---",
    "Remove worktree…",
    "---",
    `Worktree of ${git.displayName} (off)`,
  ]);
  expect(spaceRows(worktree, { ...withBoth, ...off })).toContain(
    "Remove worktree… (offline) (off)",
  );
});

test("a worktree action opens the picker on the clicked Space without going there", () => {
  const { calls, actions } = recordingActions();
  const target = spaceTarget(git, local);
  const menus = [
    spaceMenu(target, actions, spaceOptions),
    createInSpaceMenu(target, actions, { scratch: undefined, onOpenNewTerminal: () => {} }),
  ];
  for (const entry of menus.flat()) {
    if (entry && "id" in entry && entry.id?.endsWith("-worktree")) entry.onSelect?.();
  }
  expect(calls).toEqual([
    ["pickWorktree", "new", git],
    ["pickWorktree", "open", git],
    ["pickWorktree", "new", git],
    ["pickWorktree", "open", git],
  ]);
});

test("a Space path is its checkout root, then its folder", () => {
  expect(resolveSpacePath({ checkoutPath: "/repo", folder: "/repo/apps" })).toBe("/repo");
  expect(resolveSpacePath({ checkoutPath: null, folder: "/notes" })).toBe("/notes");
  expect(resolveSpacePath({ checkoutPath: "", folder: "/notes" })).toBe("/notes");
  expect(resolveSpacePath({ checkoutPath: null, folder: " " })).toBe(null);
});

test("the + of Spaces says why no Space can be made", () => {
  const { calls, actions } = recordingActions();
  const menu = createPlaceMenu(other, actions);
  expect(rows(menu)).toEqual(["New Space", "New computer…"]);
  pick(menu, "New Space");
  expect(calls).toEqual([["createSpace", "tokyo"]]);
  expect(rows(createPlaceMenu({ ...other, ...off }, actions))[0]).toBe("New Space (offline) (off)");
});

test("an agent is lent and taken back from its menu", () => {
  const { calls, actions } = recordingActions();
  const options = { onRename: NOTHING, onDelete: NOTHING };
  const menuOf = (over: Parameters<typeof makeFixtureInboxEntry>[0]) => {
    const entry = makeFixtureInboxEntry(over);
    return {
      entry,
      menu: agentMenu({ target: entry.target, entry, placed: true }, actions, options),
    };
  };
  const loan = {
    botId: "pr",
    botName: "PR acceptance",
    avatar: { seed: 4111, tone: 1 },
    answering: false,
  };

  const own = menuOf({});
  expect(rows(own.menu).slice(-4)).toEqual([
    "Mute (push only)",
    "Lend to a Bot…",
    "---",
    "Delete…",
  ]);
  pick(own.menu, "Lend to a Bot…");
  const lent = menuOf({ loan });
  pick(lent.menu, "Take back");
  expect(calls).toEqual([
    ["lend", own.entry],
    ["takeBack", lent.entry],
  ]);

  expect(rows(menuOf({ computerOffline: true }).menu)).toContain("Lend to a Bot (offline) (off)");
  expect(rows(menuOf({ agent: "" }).menu).join()).not.toContain("Lend");
});

test("an agent is deleted from its menu, what a Bot works on is not", () => {
  const { calls, actions } = recordingActions();
  const options = { onRename: NOTHING, onDelete: NOTHING };
  const menu = agentMenu(agent("t1"), actions, options);
  expect(rows(menu)[0]).toBe("Rename");
  expect(rows(menu).slice(-2)).toEqual(["---", "Delete…"]);
  // A mark goes to the computer and core of the terminal.
  pick(menu, "Pin");
  expect(calls).toEqual([["markAgent", agent("t1").target, "pin"]]);
  // Outside the Spaces there is no pane that could keep a name.
  const loose = agent("t2", { placed: false, entry: null });
  expect(rows(agentMenu(loose, actions, options))).toEqual(["---", "Delete…"]);
  expect(rows(agentMenu(ofBot("task"), actions, options))).toEqual([]);
});

test("Done and Idle are read and deleted together, the other groups are not", () => {
  const { calls, actions } = recordingActions();
  let deleting: readonly SidebarAgentTarget[] = [];
  const unread = agent("t1", { entry: makeFixtureInboxEntry({ terminalId: "t1", unread: true }) });
  const members = [
    unread,
    agent("t2"),
    ofBot("task"),
    agent("t4", {
      entry: makeFixtureInboxEntry({ terminalId: "t4", unread: false, computerOffline: true }),
    }),
  ];
  const menu = agentGroupMenu({ state: "done", members }, actions, (agents) => {
    deleting = agents;
  });
  // The one of a Bot and the one out of reach stay.
  expect(rows(menu)).toEqual(["Mark all as read", "---", "Delete all 2…"]);
  pick(menu, "Mark all as read");
  pick(menu, "Delete all 2…");
  expect(calls).toEqual([["markAgent", unread.target, "read"]]);
  expect(deleting).toEqual(members.slice(0, 2));
  for (const state of ["needs", "working", "snoozed", null] as const) {
    expect(agentGroupMenu({ state, members }, actions, NOTHING)).toEqual([]);
  }
});

test("a row of several agents means those it is not true of yet", () => {
  const { calls, actions } = recordingActions();
  const read = { unread: false, pinned: true };
  const agents = [
    agent("t1", { entry: makeFixtureInboxEntry({ terminalId: "t1", ...read }) }),
    agent("t2"),
  ];
  let deleted = 0;
  const menu = agentsMenu(agents, actions, () => (deleted += 1));
  expect(rows(menu)).toEqual(["Pin", "Mark as read (off)", "Remind in 1 hour", "---", "Delete 2…"]);
  pick(menu, "Pin");
  pick(menu, "Remind in 1 hour");
  pick(menu, "Delete 2…");
  const [one, two] = agents.map(({ target }) => target);
  expect(calls).toEqual([
    ["markAgent", two, "pin"],
    ["markAgent", one, "snooze"],
    ["markAgent", two, "snooze"],
  ]);
  expect(deleted).toBe(1);
});

test("a Remote machine out of reach says why and can be tried again or removed", () => {
  const { actions } = recordingActions();
  const options = { nowMs: NOW_MS, onReconnect: NOTHING, onRemove: NOTHING };
  const machine: RemoteMachineGroupSliceVm = {
    environmentId: "local",
    id: "build-box",
    name: "build-box",
    state: "offline",
    why: "cannot reach box: ssh: connect to host box port 22: Operation timed out",
    sinceMs: NOW_MS - 3_600_000,
    host: null,
    online: false,
    freshness: "fresh",
    terminalCount: 0,
    spaceCount: 0,
  };
  expect(rows(machineMenu({ kind: "machine", machine }, actions, options))).toEqual([
    "Reconnect",
    "New Space (offline) (off)",
    "---",
    "Remove…",
    "---",
    "Operation timed out. Offline 1h (off)",
  ]);
  const online = { ...machine, online: true };
  expect(rows(machineMenu({ kind: "machine", machine: online }, actions, options))).toEqual([
    "New Space",
    "---",
    "Remove…",
  ]);
});

test("a question says what is lost and what stays", () => {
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

test("closing names the agent it would end", () => {
  const asks = (
    working: string[],
    waiting: string[],
    kind: "tab" | "pane" | "space" = "tab",
    name = "",
  ) => {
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

test("a picked icon wins over the one of the turn", () => {
  const picked = { color: "label-gray", shape: "ring" } as const;
  expect(spaceIconOf({ "space:local:a": picked }, "space:local:a", 1)).toEqual(picked);
  expect(spaceIconOf({}, "space:local:b", 4)).toEqual({
    color: "label-violet",
    shape: "bottom-left",
  });
});

test("a computer is shown alone from its menu, and so are all of them again", () => {
  const { calls, actions } = recordingActions();
  const filterRow = (shownAlone: boolean | null, computer = other) =>
    computerMenu({ kind: "computer", computer }, actions, {
      serviceOrigin: "",
      nowMs: NOW_MS,
      shownAlone,
    }).flatMap((item) => (item && "id" in item && item.id === "computer-filter" ? [item] : []))[0];
  expect(filterRow(null)).toBe(undefined);
  expect(filterRow(false, { ...other, isSelf: true })?.label).toBe("Show only this computer");
  expect(filterRow(false)?.label).toBe(`Show only ${other.name}`);
  expect(filterRow(true)?.label).toBe("Show all computers");
  filterRow(false)?.onSelect?.();
  filterRow(true)?.onSelect?.();
  expect(calls).toEqual([["showComputer", other.environmentId], ["showAllComputers"]]);
});
