import type { ComputerGroupSliceVm, ScratchSnapshot } from "sigo-native";

import type { DesktopMenuEntry } from "../ui/index.ts";
import { scratchDisabledHint } from "../workbench/scratch/scratch-sheet-model.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import type { SidebarAgentTarget, SidebarRowTarget } from "./sidebar-row.ts";
import { formatOfflineDuration, isGitCheckoutSpace } from "./spaces-model.ts";

type ComputerTarget = Extract<SidebarRowTarget, { kind: "computer" }>;
type SpaceTarget = Extract<SidebarRowTarget, { kind: "space" }>;

/** The line under a menu: what the row does not have room to say. */
function footer(text: string): readonly DesktopMenuEntry[] {
  return text ? [{ type: "separator" }, { id: "footer", label: text, disabled: true }] : [];
}

/** Rows that are off because their computer cannot be reached say so (`DeskSidebarMenus`). */
function unless(offline: boolean, onSelect: () => void) {
  return offline ? { disabled: true, hint: "Offline" } : { onSelect };
}

export function computerMenu(
  { computer }: ComputerTarget,
  actions: SidebarActions,
  options: { readonly serviceOrigin: string; readonly nowMs: number },
): readonly DesktopMenuEntry[] {
  const { environmentId, isSelf, online } = computer;
  return [
    {
      id: "computer-new-space",
      label: "New Space",
      icon: "plus",
      shortcut: "mod+n",
      ...unless(!online || !computer.canCreate, () => actions.createSpace(environmentId)),
    },
    { type: "separator" },
    options.serviceOrigin
      ? {
          id: "computer-show",
          label: "Show in My computers",
          icon: "laptop",
          onSelect: () =>
            actions.openInBrowser(
              `${options.serviceOrigin}/computers/${encodeURIComponent(environmentId)}`,
            ),
        }
      : null,
    {
      id: "computer-settings",
      label: "Computer settings…",
      icon: "settings",
      onSelect: () => actions.openSettings(isSelf ? "general" : "devices"),
    },
    ...footer(online ? "" : formatOfflineDuration(computer.lastSeenAtMs, options.nowMs)),
  ];
}

/** The `+` of Spaces: a Space on the computer in use, or one more computer. */
export function createPlaceMenu(
  computer: ComputerGroupSliceVm | undefined,
  actions: SidebarActions,
): readonly DesktopMenuEntry[] {
  return [
    {
      id: "place-new-space",
      label: "New Space",
      icon: "plus",
      shortcut: "mod+n",
      ...(computer?.online && computer.canCreate
        ? { onSelect: () => actions.createSpace(computer.environmentId) }
        : { disabled: true, hint: "Offline" }),
    },
    {
      id: "place-new-computer",
      label: "New computer…",
      icon: "laptop",
      onSelect: () => actions.openSettings("devices"),
    },
  ];
}

/** `New worktree…` and `Open worktree…`, which both start from the Space. */
function worktreeRows(target: SpaceTarget, actions: SidebarActions): readonly DesktopMenuEntry[] {
  if (!isGitCheckoutSpace(target.space)) return [];
  const pick = (mode: "new" | "open") =>
    unless(!target.computer.online, () =>
      actions.openSpace(target.space.spaceId, () => actions.pickWorktree(mode)),
    );
  return [
    { type: "separator" },
    { id: "space-new-worktree", label: "New worktree…", icon: "git-branch", ...pick("new") },
    { id: "space-open-worktree", label: "Open worktree…", icon: "git-branch", ...pick("open") },
  ];
}

export function spaceMenu(
  target: SpaceTarget,
  actions: SidebarActions,
  options: { readonly nowMs: number; readonly onRename: () => void },
): readonly DesktopMenuEntry[] {
  const { space, computer } = target;
  const path = (space.checkoutPath ?? space.folder).trim();
  const behind = space.behind ?? 0;
  const branch = space.branch?.trim() ?? "";
  const commits = behind === 1 ? "1 commit behind remote" : `${behind} commits behind remote`;
  return [
    {
      id: "space-rename",
      label: "Rename",
      icon: "pencil",
      ...unless(!computer.online, options.onRename),
    },
    computer.isSelf && path
      ? {
          id: "space-open-in-finder",
          label: "Open in Finder",
          icon: "folder-open",
          onSelect: () => actions.revealInFinder(path),
        }
      : null,
    path
      ? {
          id: "space-copy-path",
          label: "Copy path",
          icon: "copy",
          onSelect: () => actions.copyPath(path),
        }
      : null,
    ...worktreeRows(target, actions),
    ...footer(
      computer.online
        ? [branch, behind > 0 ? commits : ""].filter(Boolean).join(" · ")
        : formatOfflineDuration(computer.lastSeenAtMs, options.nowMs),
    ),
  ];
}

/** The `+` of a Space. */
export function createInSpaceMenu(
  target: SpaceTarget,
  actions: SidebarActions,
  options: {
    readonly scratch: ScratchSnapshot | undefined;
    readonly onOpenNewTerminal: () => void;
  },
): readonly DesktopMenuEntry[] {
  const { spaceId } = target.space;
  const { scratch } = options;
  const scratchOff = scratch !== undefined && !scratch.open && scratch.disabledReason.length > 0;
  return [
    {
      id: "create-terminal",
      label: "Terminal",
      icon: "terminal",
      shortcut: "mod+t",
      onSelect: () => actions.createTerminal(spaceId),
    },
    {
      id: "open-new-terminal-dialog",
      label: "New terminal…",
      icon: "square",
      onSelect: () => actions.openSpace(spaceId, options.onOpenNewTerminal),
    },
    {
      id: "create-scratch",
      label: scratch?.open ? "Hide Scratch" : "New Scratch Terminal",
      // The dot says that something still runs in the hidden Scratch, as in the View menu.
      icon: scratch?.foregroundBusy && !scratch.open ? "terminal-active" : "terminal",
      ...(scratchOff
        ? { disabled: true, hint: scratchDisabledHint(scratch.disabledReason) }
        : { shortcut: "mod+j", onSelect: actions.toggleScratch }),
    },
    ...worktreeRows(target, actions),
  ];
}

/** An agent of the list (decision 0166). No row of this menu affects another. */
export function agentMenu(
  { coreId, terminalId, entry }: SidebarAgentTarget,
  actions: SidebarActions,
): readonly DesktopMenuEntry[] {
  if (!entry) return [];
  const mark = (name: Parameters<SidebarActions["markAgent"]>[2]) => () =>
    actions.markAgent(coreId, terminalId, name);
  return [
    entry.pinned
      ? { id: "agent-unpin", label: "Unpin", icon: "pin-off", onSelect: mark("unpin") }
      : { id: "agent-pin", label: "Pin", icon: "pin", onSelect: mark("pin") },
    {
      id: "agent-unread",
      label: "Mark as unread",
      icon: "check",
      ...(entry.unread ? { disabled: true } : { onSelect: mark("unread") }),
    },
    entry.snoozed
      ? {
          id: "agent-unsnooze",
          label: "Cancel reminder",
          icon: "clock",
          onSelect: mark("unsnooze"),
        }
      : { id: "agent-snooze", label: "Remind in 1 hour", icon: "clock", onSelect: mark("snooze") },
    { type: "separator" },
    {
      id: "agent-mute",
      label: entry.muted ? "Unmute" : "Mute (push only)",
      icon: entry.muted ? "bell" : "bell-off",
      onSelect: mark(entry.muted ? "unmute" : "mute"),
    },
  ];
}

export function accountMenu(
  actions: SidebarActions,
  options: {
    readonly explainers: boolean;
    readonly onSettings: () => void;
    readonly onExplainers: () => void;
  },
): readonly DesktopMenuEntry[] {
  return [
    {
      id: "account-settings",
      label: "Settings",
      icon: "settings",
      shortcut: "mod+,",
      onSelect: options.onSettings,
    },
    {
      id: "account-add-phone",
      label: "Add phone…",
      icon: "smartphone",
      onSelect: () => actions.openSettings("add-phone"),
    },
    options.explainers
      ? {
          id: "account-explainers",
          label: "Explainers",
          icon: "book-open",
          onSelect: options.onExplainers,
        }
      : null,
    { type: "separator" },
    { id: "account-sign-out", label: "Sign out", icon: "log-out", onSelect: actions.signOut },
  ];
}
