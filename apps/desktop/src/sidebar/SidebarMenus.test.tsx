import { expect, test } from "nsh/test";
import type { ComputerGroupSliceVm, SidebarSpaceSliceVm } from "sigo-native";

import type { DesktopMenuEntry } from "../ui/index.ts";
import { buildComputerContextMenuItems, buildSpaceContextMenuItems } from "./sidebar-menus.ts";
import { resolveSpacePath } from "./space-path.ts";
import { makeSpacesFixtureSlice, SPACES_FIXTURE_NOW_MS } from "./spaces-fixture-data.ts";

const computers = makeSpacesFixtureSlice("all").computers;

function computer(environmentId: string): ComputerGroupSliceVm {
  const found = computers.find((entry) => entry.environmentId === environmentId);
  if (!found) throw new Error(`no fixture Computer ${environmentId}`);
  return found;
}

function space(spaceId: string): SidebarSpaceSliceVm {
  const found = computers.flatMap((entry) => entry.spaces).find((s) => s.spaceId === spaceId);
  if (!found) throw new Error(`no fixture Space ${spaceId}`);
  return found;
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

const computerActions = {
  onCreateSpace: () => {},
  onShowInMyComputers: () => {},
  onOpenComputerSettings: () => {},
};
const spaceActions = {
  onRename: () => {},
  onOpenInFinder: () => {},
  onCopyPath: () => {},
  onOpenWorktreePicker: () => {},
};
const computerRows = (entry: ComputerGroupSliceVm) =>
  rows(buildComputerContextMenuItems(entry, SPACES_FIXTURE_NOW_MS, computerActions));
const spaceRows = (entry: SidebarSpaceSliceVm, on: ComputerGroupSliceVm) =>
  rows(buildSpaceContextMenuItems(entry, on, spaceActions));

const local = computer("env-local");
const offline = computer("env-tokyo");
const otherOnline: ComputerGroupSliceVm = {
  ...offline,
  status: "online",
  online: true,
  canCreate: true,
};

test("Computer menu: this computer, another online, offline, and not reachable yet", () => {
  expect(computerRows(local)).toEqual([
    "New Space",
    "---",
    "Show in My computers",
    "Computer settings...",
  ]);
  expect(computerRows(otherOnline)).toEqual([
    "New Space - Only available on this computer (off)",
    "---",
    "Show in My computers",
  ]);
  expect(computerRows(offline)).toEqual([
    "New Space - Offline (off)",
    "---",
    "Show in My computers",
    "---",
    "Offline 12 min (off)",
  ]);
  expect(computerRows(computer("env-refused"))).toEqual([
    "New Space - Unable to access (off)",
    "---",
    "Show in My computers",
  ]);
});

test("Space menu: Git, behind remote, not Git, and this computer offline", () => {
  const git = [
    "Rename",
    "Open in Finder",
    "Copy path",
    "---",
    "New worktree...",
    "Open worktree...",
    "---",
  ];
  expect(spaceRows(space("space-sigo"), local)).toEqual([...git, "main (off)"]);
  expect(spaceRows(space("space-acme"), local)).toEqual([
    ...git,
    "develop \u00b7 3 commits behind remote (off)",
  ]);
  expect(spaceRows({ ...space("space-acme"), behind: 1 }, local).at(-1)).toBe(
    "develop \u00b7 1 commit behind remote (off)",
  );
  expect(spaceRows(space("space-notes"), local)).toEqual([
    "Rename",
    "Open in Finder",
    "Copy path",
    "---",
    "New worktree... - Not a Git repository (off)",
    "Open worktree... - Not a Git repository (off)",
  ]);
  expect(spaceRows(space("space-sigo"), { ...local, status: "offline", online: false })).toEqual([
    "Rename - Offline (off)",
    "Open in Finder",
    "Copy path",
    "---",
    "New worktree... - Offline (off)",
    "Open worktree... - Offline (off)",
    "---",
    "main (off)",
  ]);
});

test("Space menu: another Computer and an existing worktree row", () => {
  expect(spaceRows(space("space-api"), otherOnline)).toEqual([
    "Rename",
    "Copy path",
    "---",
    "New worktree...",
    "Open worktree...",
  ]);
  expect(spaceRows(space("space-api"), offline)).toEqual([
    "Rename - Offline (off)",
    "Copy path",
    "---",
    "New worktree... - Offline (off)",
    "Open worktree... - Offline (off)",
  ]);
  expect(spaceRows(space("space-wt-1"), local)).toEqual([
    "Rename",
    "Open in Finder",
    "Copy path",
    "---",
    "feat/sigo-1105 (off)",
  ]);
});

test("a Space path is its checkout root, then its folder", () => {
  expect(resolveSpacePath({ checkoutPath: "/repo", folder: "/repo/apps" })).toBe("/repo");
  expect(resolveSpacePath({ checkoutPath: null, folder: "/notes" })).toBe("/notes");
  expect(resolveSpacePath({ checkoutPath: "", folder: "/notes" })).toBe("/notes");
  expect(resolveSpacePath({ checkoutPath: null, folder: " " })).toBe(null);
});
