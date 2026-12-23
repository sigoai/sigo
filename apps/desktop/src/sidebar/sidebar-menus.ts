import type { ComputerGroupSliceVm, SidebarSpaceSliceVm } from "sigo-native";

import type { DesktopMenuEntry } from "../ui/index.ts";
import type { WorktreePickerMode } from "../workbench/worktree/open-worktree-picker.ts";
import { resolveSpacePath } from "./space-path.ts";
import { formatOfflineDuration, isGitCheckoutSpace } from "./spaces-model.ts";

const NOT_A_GIT_REPOSITORY = "Not a Git repository";
// removed by SIGO-1214, which routes New Space to other Computers.
const ONLY_ON_THIS_COMPUTER = "Only available on this computer";

/** Why a Computer cannot be used now, or `null` when it is online. */
export function computerUnavailableReason(computer: ComputerGroupSliceVm): string | null {
  if (computer.online) return null;
  switch (computer.status.trim().toLowerCase()) {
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

/** Why `New Space` cannot be used on a Computer, or `null` when it can. */
export function newSpaceUnavailableReason(computer: ComputerGroupSliceVm): string | null {
  const unavailable = computerUnavailableReason(computer);
  if (unavailable) return unavailable;
  if (!computer.isSelf) return ONLY_ON_THIS_COMPUTER;
  return computer.canCreate ? null : "Unavailable";
}

/** Why the worktree actions cannot be used on a Space, or `null` when they can. */
export function worktreeUnavailableReason(
  space: SidebarSpaceSliceVm | undefined,
  computer: ComputerGroupSliceVm,
): string | null {
  return (
    computerUnavailableReason(computer) ?? (isGitCheckoutSpace(space) ? null : NOT_A_GIT_REPOSITORY)
  );
}

/**
 * A native menu row that stays in place when it cannot be used. `NSMenu` has no trailing note
 * (Decision 0156), so the reason is part of the label.
 */
function menuRow(
  row: {
    readonly id: string;
    readonly label: string;
    readonly icon:
      | "copy"
      | "folder-open"
      | "git-branch"
      | "laptop"
      | "pencil"
      | "plus"
      | "settings";
    readonly onSelect: () => void;
  },
  unavailableReason: string | null = null,
): DesktopMenuEntry {
  if (unavailableReason === null) return row;
  const { id, label, icon } = row;
  return { id, label: `${label} - ${unavailableReason}`, icon, disabled: true };
}

/** A fact about the object under a separator: a disabled row, because `NSMenu` has no footer. */
function menuFooter(id: string, facts: readonly (string | null)[]): DesktopMenuEntry[] {
  const label = facts.filter((fact) => fact !== null).join(" \u00b7 ");
  return label.length > 0 ? [{ type: "separator" }, { id, label, disabled: true }] : [];
}

function behindRemoteLabel(behind: number | null | undefined): string | null {
  if (!behind || behind < 0) return null;
  return `${behind} ${behind === 1 ? "commit" : "commits"} behind remote`;
}

/**
 * Builds the native menu of a Computer row (Decision 0168). `Computer settings...` describes this
 * computer only, so other Computers do not offer it.
 */
export function buildComputerContextMenuItems(
  computer: ComputerGroupSliceVm,
  nowMs: number,
  actions: {
    readonly onCreateSpace: () => void;
    readonly onShowInMyComputers: () => void;
    readonly onOpenComputerSettings: () => void;
  },
): DesktopMenuEntry[] {
  const offline = computerUnavailableReason(computer) === "Offline";
  return [
    menuRow(
      {
        id: "computer-new-space",
        label: "New Space",
        icon: "plus",
        onSelect: actions.onCreateSpace,
      },
      newSpaceUnavailableReason(computer),
    ),
    { type: "separator" },
    menuRow({
      id: "computer-show-in-my-computers",
      label: "Show in My computers",
      icon: "laptop",
      onSelect: actions.onShowInMyComputers,
    }),
    computer.isSelf
      ? menuRow({
          id: "computer-settings",
          label: "Computer settings...",
          icon: "settings",
          onSelect: actions.onOpenComputerSettings,
        })
      : null,
    ...(offline
      ? menuFooter("computer-footer", [formatOfflineDuration(computer.lastSeenAtMs, nowMs)])
      : []),
  ];
}

/**
 * Builds the native menu of a Space row or an existing worktree row (Decision 0168). Worktree
 * rows do not offer the worktree actions. The offline duration belongs to the Computer menu.
 */
export function buildSpaceContextMenuItems(
  space: SidebarSpaceSliceVm,
  computer: ComputerGroupSliceVm,
  actions: {
    readonly onRename: () => void;
    readonly onOpenInFinder: (path: string) => void;
    readonly onCopyPath: (path: string) => void;
    readonly onOpenWorktreePicker: (spaceId: string, mode: WorktreePickerMode) => void;
  },
): DesktopMenuEntry[] {
  const path = resolveSpacePath(space);
  const worktreeReason = worktreeUnavailableReason(space, computer);
  const worktreeRow = (mode: WorktreePickerMode, label: string) =>
    menuRow(
      {
        id: `space-${mode}-worktree`,
        label,
        icon: mode === "new" ? "git-branch" : "folder-open",
        onSelect: () => actions.onOpenWorktreePicker(space.spaceId, mode),
      },
      worktreeReason,
    );
  return [
    menuRow(
      { id: "space-rename", label: "Rename", icon: "pencil", onSelect: actions.onRename },
      computerUnavailableReason(computer),
    ),
    computer.isSelf && path !== null
      ? menuRow({
          id: "space-open-in-finder",
          label: "Open in Finder",
          icon: "folder-open",
          onSelect: () => actions.onOpenInFinder(path),
        })
      : null,
    path !== null
      ? menuRow({
          id: "space-copy-path",
          label: "Copy path",
          icon: "copy",
          onSelect: () => actions.onCopyPath(path),
        })
      : null,
    ...(space.nested
      ? []
      : [
          { type: "separator" } as const,
          worktreeRow("new", "New worktree..."),
          worktreeRow("open", "Open worktree..."),
        ]),
    ...(computer.isSelf && isGitCheckoutSpace(space)
      ? menuFooter("space-footer", [space.branch?.trim() || null, behindRemoteLabel(space.behind)])
      : []),
  ];
}
