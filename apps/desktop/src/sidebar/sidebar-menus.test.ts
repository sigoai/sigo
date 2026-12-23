import { expect, test } from "nsh/test";
import type { ComputerGroupSliceVm, SidebarSpaceSliceVm } from "sigo-native";

import { makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import type { DesktopMenuEntry } from "../ui/index.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import { computerMenu, createInSpaceMenu, spaceMenu } from "./sidebar-menus.ts";
import { resolveSpacePath } from "./space-path.ts";

const NOW_MS = 1_750_000_000_000;
const [local] = makeFixtureSidebarSpaces().computers as [ComputerGroupSliceVm];
const [git] = local.spaces as [SidebarSpaceSliceVm];
const notGit = { ...git, spaceId: "space-notes", branch: null, checkoutPath: null };
const other = { ...local, environmentId: "tokyo", name: "vps-tokyo", isSelf: false };
const off = { status: "offline", online: false, lastSeenAtMs: NOW_MS - 12 * 60_000 };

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
    }),
  );
const spaceTarget = (space: SidebarSpaceSliceVm, computer: ComputerGroupSliceVm) => ({
  kind: "space" as const,
  computer,
  space,
  openSpace: { ...space, spaceId: "the-active-worktree" },
});
const spaceRows = (space: SidebarSpaceSliceVm, computer: ComputerGroupSliceVm) =>
  rows(spaceMenu(spaceTarget(space, computer), recordingActions().actions, { onRename: () => {} }));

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
  const menuOf = (status: string) =>
    computerMenu(
      { kind: "computer", computer: { ...other, status, online: false, canCreate: false } },
      actions,
      { serviceOrigin: "", nowMs: NOW_MS },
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
    "Rename",
    "Open in Finder",
    "Copy path",
    "---",
    "New worktree…",
    "Open worktree…",
    "---",
  ];
  expect(spaceRows(git, local)).toEqual([...usable, "main (off)"]);
  expect(spaceRows({ ...git, behind: 3 }, local)).toEqual([
    ...usable,
    "main · 3 commits behind remote (off)",
  ]);
  expect(spaceRows(notGit, local)).toEqual([
    "Rename",
    "Open in Finder",
    "Copy path",
    "---",
    "New worktree… (not a Git repository) (off)",
    "Open worktree… (not a Git repository) (off)",
  ]);
  expect(spaceRows(git, { ...local, ...off })).toEqual([
    "Rename (offline) (off)",
    "Open in Finder",
    "Copy path",
    "---",
    "New worktree… (offline) (off)",
    "Open worktree… (offline) (off)",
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
    "main · 1 commit behind remote (off)",
  ]);
  expect(spaceRows(git, { ...other, ...off })).toEqual([
    "Rename (offline) (off)",
    "Copy path",
    "---",
    "New worktree… (offline) (off)",
    "Open worktree… (offline) (off)",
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
    "main (off)",
  ]);
  // The computer is online, the Remote machine is not.
  expect(spaceRows({ ...remote, online: false }, local)).toContain("Rename (offline) (off)");
});

test("a worktree action opens the picker on the clicked Space without going there", () => {
  const { calls, actions } = recordingActions();
  const target = spaceTarget(git, local);
  const menus = [
    spaceMenu(target, actions, { onRename: () => {} }),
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
