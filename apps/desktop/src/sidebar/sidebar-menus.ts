import type { ComputerGroupSliceVm, ScratchSnapshot } from "sigo-native";

import { type DesktopMenuEntry, menuLabel } from "../ui/index.ts";
import { scratchDisabledHint } from "../workbench/scratch/scratch-sheet-model.ts";
import type { WorktreePickerMode } from "../workbench/worktree/open-worktree-picker.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import type { SidebarAgentTarget, SidebarRowTarget } from "./sidebar-row.ts";
import { resolveSpacePath } from "./space-path.ts";
import {
  type ComputerUpdateNotice,
  formatOfflineDuration,
  isGitCheckoutSpace,
  resolveComputerUpdate,
} from "./spaces-model.ts";

type ComputerTarget = Extract<SidebarRowTarget, { kind: "computer" }>;
type SpaceTarget = Extract<SidebarRowTarget, { kind: "space" }>;

/** The line under a menu: what the row does not have room to say. */
function footer(text: string): readonly DesktopMenuEntry[] {
  return text ? [{ type: "separator" }, { id: "footer", label: text, disabled: true }] : [];
}

type MenuRow = Exclude<DesktopMenuEntry, null | undefined | false | { type: "separator" }>;

/** A row that stays when it cannot be used, and then says why. */
function row(
  { label, onSelect, ...rest }: MenuRow & { readonly label: string },
  unavailableReason: string | null,
): DesktopMenuEntry {
  return {
    ...rest,
    label: menuLabel(label, unavailableReason),
    ...(unavailableReason === null ? { ...(onSelect && { onSelect }) } : { disabled: true }),
  };
}

/** Why a computer cannot be used now, or `null` when it is online. */
function computerUnavailableReason({ online, status }: ComputerGroupSliceVm): string | null {
  if (online) return null;
  switch (status.trim().toLowerCase()) {
    case "update_computer":
      return "Needs an update";
    case "update_app":
      return "Update Sigo first";
    case "refused":
      return "Unable to access";
    case "pending_approval":
      return "Approval required";
    case "sleeping":
    case "hibernated":
      return "Sleeping";
    case "waking":
    case "starting":
      return "Waking";
    case "connecting":
      return "Connecting";
    default:
      return "Offline";
  }
}

/** Why a Space cannot be changed now, or `null` when it can. */
function spaceUnavailableReason({ space, computer }: SpaceTarget): string | null {
  return computerUnavailableReason(computer) ?? (space.online ? null : "Offline");
}

/** Why `New Space` cannot be used on a computer, or `null` when it can. */
export function newSpaceUnavailableReason(computer: ComputerGroupSliceVm): string | null {
  const unavailable = computerUnavailableReason(computer);
  if (unavailable) return unavailable;
  return computer.canCreate ? null : "Unavailable";
}

/** What to do about a computer that this app is too old for, or that is too old itself. */
function updateRows(
  { side }: ComputerUpdateNotice,
  { environmentId }: ComputerGroupSliceVm,
  actions: SidebarActions,
): readonly DesktopMenuEntry[] {
  return [
    side === "app"
      ? {
          id: "computer-update-app",
          label: "Update Sigo…",
          icon: "settings",
          onSelect: () => actions.openSettings("general"),
        }
      : null,
    {
      id: "computer-retry",
      label: "Try again",
      icon: "refresh-cw",
      onSelect: () => actions.retryComputer(environmentId),
    },
    { type: "separator" },
  ];
}

export function computerMenu(
  { computer }: ComputerTarget,
  actions: SidebarActions,
  options: { readonly serviceOrigin: string; readonly nowMs: number },
): readonly DesktopMenuEntry[] {
  const { environmentId, isSelf } = computer;
  const update = resolveComputerUpdate(computer);
  return [
    ...(update ? updateRows(update, computer, actions) : []),
    row(
      {
        id: "computer-new-space",
        label: "New Space",
        icon: "plus",
        shortcut: "mod+shift+n",
        onSelect: () => actions.createSpace(environmentId),
      },
      newSpaceUnavailableReason(computer),
    ),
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
    // Computer settings describe this computer only.
    isSelf
      ? {
          id: "computer-settings",
          label: "Computer settings…",
          icon: "settings",
          onSelect: () => actions.openSettings("general"),
        }
      : null,
    ...footer(
      computerUnavailableReason(computer) === "Offline"
        ? formatOfflineDuration(computer.lastSeenAtMs, options.nowMs)
        : (update?.detail ?? ""),
    ),
  ];
}

/** `New worktree…` and `Open worktree…` of the Space, which does not have to be in front. */
function worktreeRows(target: SpaceTarget, actions: SidebarActions): readonly DesktopMenuEntry[] {
  const { space } = target;
  // The layout of a Remote machine does not say which repository a Space is in.
  const reason =
    spaceUnavailableReason(target) ??
    (space.isRemoteMachine
      ? "Not available on a Remote machine"
      : isGitCheckoutSpace(space)
        ? null
        : "Not a Git repository");
  const pick = (mode: WorktreePickerMode, label: string) =>
    row(
      {
        id: `space-${mode}-worktree`,
        label,
        icon: "git-branch",
        onSelect: () => actions.pickWorktree(mode, space),
      },
      reason,
    );
  return [{ type: "separator" }, pick("new", "New worktree…"), pick("open", "Open worktree…")];
}

export function spaceMenu(
  target: SpaceTarget,
  actions: SidebarActions,
  options: { readonly onRename: () => void },
): readonly DesktopMenuEntry[] {
  const { space, computer } = target;
  const path = resolveSpacePath(space);
  const behind = space.behind ?? 0;
  const branch = space.branch?.trim() ?? "";
  const commits = behind === 1 ? "1 commit behind remote" : `${behind} commits behind remote`;
  return [
    row(
      { id: "space-rename", label: "Rename", icon: "pencil", onSelect: options.onRename },
      spaceUnavailableReason(target),
    ),
    computer.isSelf && !space.isRemoteMachine && path
      ? {
          id: "space-open-in-finder",
          label: "Open in Finder",
          icon: "folder-open",
          onSelect: () => actions.openInFinder(path),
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
    // How long a computer is offline is a fact of the computer, and stands in its own menu.
    ...footer(
      computer.isSelf ? [branch, behind > 0 ? commits : ""].filter(Boolean).join(" · ") : "",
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
  const { openSpace } = target;
  const { scratch } = options;
  const scratchOff = scratch !== undefined && !scratch.open && scratch.disabledReason.length > 0;
  return [
    {
      id: "create-agent",
      label: "New agent",
      icon: "pencil",
      shortcut: "mod+n",
      onSelect: () => actions.openSpace(openSpace, actions.openHome),
    },
    {
      id: "create-terminal",
      label: "Terminal",
      icon: "terminal",
      shortcut: "mod+t",
      onSelect: () => actions.createTerminal(openSpace),
    },
    {
      id: "open-new-terminal-dialog",
      label: "New terminal…",
      icon: "square",
      onSelect: () => actions.openSpace(openSpace, options.onOpenNewTerminal),
    },
    {
      id: "create-scratch",
      label: menuLabel(
        scratch?.open ? "Hide Scratch" : "New Scratch Terminal",
        scratchOff ? scratchDisabledHint(scratch.disabledReason) : null,
      ),
      // The dot says that something still runs in the hidden Scratch, as in the View menu.
      icon: scratch?.foregroundBusy && !scratch.open ? "terminal-active" : "terminal",
      ...(scratchOff ? { disabled: true } : { shortcut: "mod+j", onSelect: actions.toggleScratch }),
    },
    ...worktreeRows(target, actions),
  ];
}

/** An agent under a Space or in Pinned (decision 0166). No row of this menu affects another. */
export function agentMenu(
  { environmentId, coreId, terminalId, entry }: SidebarAgentTarget,
  actions: SidebarActions,
): readonly DesktopMenuEntry[] {
  if (!entry) return [];
  const mark = (name: Parameters<SidebarActions["markAgent"]>[1]) => () =>
    actions.markAgent({ environmentId, coreId, terminalId }, name);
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
