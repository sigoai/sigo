import type { ComputerGroupSliceVm, ScratchSnapshot } from "sigo-native";

import { type DesktopMenuEntry, menuLabel } from "../ui/index.ts";
import { scratchDisabledHint } from "../workbench/scratch/scratch-sheet-model.ts";
import type { WorktreePickerMode } from "../workbench/worktree/open-worktree-picker.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import type { SidebarRowTarget } from "./sidebar-row.ts";
import { resolveSpacePath } from "./space-path.ts";
import {
  type ComputerUpdateNotice,
  formatOfflineDuration,
  isGitCheckoutSpace,
  resolveComputerUpdate,
  worktreeOf,
} from "./spaces-model.ts";

type ComputerTarget = Extract<SidebarRowTarget, { kind: "computer" }>;
type MachineTarget = Extract<SidebarRowTarget, { kind: "machine" }>;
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
  return computer.permissions.canCreate ? null : "Unavailable";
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
  options: {
    readonly serviceOrigin: string;
    readonly nowMs: number;
    /** This computer is the only one listed; `null` when there is no other. */
    readonly shownAlone: boolean | null;
  },
): readonly DesktopMenuEntry[] {
  const { environmentId, isSelf, name } = computer;
  const update = resolveComputerUpdate(computer);
  return [
    ...(update ? updateRows(update, computer, actions) : []),
    row(
      {
        id: "computer-new-space",
        label: "New Space",
        icon: "plus",
        shortcut: "mod+n",
        onSelect: () => actions.createSpace(environmentId),
      },
      newSpaceUnavailableReason(computer),
    ),
    { type: "separator" },
    options.shownAlone === null
      ? null
      : {
          id: "computer-filter",
          label: options.shownAlone
            ? "Show all computers"
            : `Show only ${isSelf ? "this computer" : name}`,
          icon: "list-filter",
          onSelect: options.shownAlone
            ? actions.showAllComputers
            : () => actions.showComputer(environmentId),
        },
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

/** A remote machine. What keeps it from being reached is the line under the menu. */
export function machineMenu(
  { machine }: MachineTarget,
  actions: SidebarActions,
  options: {
    readonly nowMs: number;
    readonly onReconnect: () => void;
    readonly onRemove: () => void;
  },
): readonly DesktopMenuEntry[] {
  // ssh names the address and the port first, and the reason last.
  const why = (machine.why ?? "").trim().replace(/\.$/, "").split(": ").at(-1) ?? "";
  const offline = formatOfflineDuration(machine.sinceMs, options.nowMs);
  return [
    machine.online
      ? null
      : {
          id: "machine-reconnect",
          label: "Reconnect",
          icon: "refresh-cw",
          onSelect: options.onReconnect,
        },
    row(
      {
        id: "machine-new-space",
        label: "New Space",
        icon: "plus",
        onSelect: () => actions.createSpace(machine.environmentId, machine.id),
      },
      machine.online ? null : "Offline",
    ),
    { type: "separator" },
    {
      id: "machine-remove",
      label: "Remove…",
      icon: "trash-2",
      destructive: true,
      onSelect: options.onRemove,
    },
    ...footer(machine.online ? "" : [why, offline].filter(Boolean).join(". ")),
  ];
}

/** The `+` of Spaces: a Space on the computer that is listed or in use, or one more computer. */
export function createPlaceMenu(
  computer: ComputerGroupSliceVm | undefined,
  actions: SidebarActions,
): readonly DesktopMenuEntry[] {
  return [
    row(
      {
        id: "place-new-space",
        label: "New Space",
        icon: "plus",
        shortcut: "mod+n",
        ...(computer && { onSelect: () => actions.createSpace(computer.environmentId) }),
      },
      computer ? newSpaceUnavailableReason(computer) : "Offline",
    ),
    {
      id: "place-new-computer",
      label: "New computer…",
      icon: "laptop",
      onSelect: () => actions.openSettings("devices"),
    },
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
  const pick = (mode: WorktreePickerMode, label: string, icon: "plus" | "git-branch") =>
    row(
      {
        id: `space-${mode}-worktree`,
        label,
        icon,
        onSelect: () => actions.pickWorktree(mode, space),
      },
      reason,
    );
  return [
    { type: "separator" },
    pick("new", "New worktree…", "plus"),
    pick("open", "Open worktree…", "git-branch"),
  ];
}

export function spaceMenu(
  target: SpaceTarget,
  actions: SidebarActions,
  options: {
    readonly onRename: () => void;
    /** `null` when the row has no dots to change. */
    readonly onIcon: (() => void) | null;
    readonly onClose: () => void;
    readonly onRemoveWorktree: () => void;
  },
): readonly DesktopMenuEntry[] {
  const { space, computer } = target;
  const path = resolveSpacePath(space);
  const behind = space.behind ?? 0;
  const branch = space.branch?.trim() ?? "";
  const commits = behind === 1 ? "1 commit behind remote" : `${behind} commits behind remote`;
  const checkout = worktreeOf(space, computer);
  const reason = spaceUnavailableReason(target);
  const about = [checkout ? `Worktree of ${checkout}` : branch, behind > 0 ? commits : ""];
  return [
    computer.isSelf && !space.isRemoteMachine && path
      ? {
          id: "space-reveal-in-finder",
          label: "Reveal in Finder",
          icon: "folder-open",
          onSelect: () => actions.openInFinder(path),
        }
      : null,
    row(
      { id: "space-rename", label: "Rename", icon: "pencil", onSelect: options.onRename },
      reason,
    ),
    options.onIcon
      ? { id: "space-icon", label: "Icon…", icon: "grip", onSelect: options.onIcon }
      : null,
    path
      ? {
          id: "space-copy-path",
          label: "Copy path",
          icon: "copy",
          onSelect: () => actions.copyPath(path),
        }
      : null,
    ...(checkout === null ? worktreeRows(target, actions) : []),
    { type: "separator" },
    row({ id: "space-close", label: "Close Space", icon: "x", onSelect: options.onClose }, reason),
    ...(checkout === null
      ? []
      : [
          { type: "separator" } as const,
          row(
            {
              id: "space-remove-worktree",
              label: "Remove worktree…",
              icon: "trash-2",
              destructive: true,
              onSelect: options.onRemoveWorktree,
            },
            reason,
          ),
        ]),
    // How long a computer is offline is a fact of the computer, and stands in its own menu.
    ...footer(about.filter(Boolean).join(" · ")),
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
  const { space } = target;
  const { scratch } = options;
  const scratchOff = scratch !== undefined && !scratch.open && scratch.disabledReason.length > 0;
  return [
    {
      id: "create-terminal",
      label: "Terminal",
      icon: "terminal",
      shortcut: "mod+t",
      onSelect: () => actions.createTerminal(space),
    },
    {
      id: "open-new-terminal-dialog",
      label: "New terminal…",
      icon: "square",
      onSelect: () => actions.openSpace(space, options.onOpenNewTerminal),
    },
    {
      id: "create-scratch",
      label: menuLabel(
        scratch?.open ? "Hide scratch terminal" : "New scratch terminal",
        scratchOff ? scratchDisabledHint(scratch.disabledReason) : null,
      ),
      // The dot says that something still runs in the hidden Scratch, as in the View menu.
      icon: scratch?.availability.foregroundBusy && !scratch.open ? "terminal-active" : "terminal",
      ...(scratchOff ? { disabled: true } : { shortcut: "mod+j", onSelect: actions.toggleScratch }),
    },
    ...worktreeRows(target, actions),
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
