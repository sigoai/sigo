import type { ComputerGroupSliceVm, ScratchSnapshot } from "sigo-native";

import type { DesktopMenuEntry } from "../ui/index.ts";
import { scratchDisabledHint } from "../workbench/scratch/scratch-sheet-model.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import type { SidebarAgentGroup } from "./sidebar-agent-groups.ts";
import { canDelete, type SidebarAgentTarget, type SidebarRowTarget } from "./sidebar-row.ts";
import { formatOfflineDuration, isGitCheckoutSpace, worktreeOf } from "./spaces-model.ts";

type ComputerTarget = Extract<SidebarRowTarget, { kind: "computer" }>;
type MachineTarget = Extract<SidebarRowTarget, { kind: "machine" }>;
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
    {
      id: "machine-new-space",
      label: "New Space",
      icon: "plus",
      ...unless(!machine.online, () => actions.createSpace(machine.environmentId, machine.id)),
    },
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
  options: {
    readonly nowMs: number;
    readonly onRename: () => void;
    /** `null` when the row has no dots to change. */
    readonly onIcon: (() => void) | null;
    readonly onClose: () => void;
    readonly onRemoveWorktree: () => void;
  },
): readonly DesktopMenuEntry[] {
  const { space, computer } = target;
  const path = (space.checkoutPath ?? space.folder).trim();
  const behind = space.behind ?? 0;
  const branch = space.branch?.trim() ?? "";
  const commits = behind === 1 ? "1 commit behind remote" : `${behind} commits behind remote`;
  const checkout = worktreeOf(space, computer);
  const about = [checkout ? `Worktree of ${checkout}` : branch, behind > 0 ? commits : ""];
  return [
    {
      id: "space-rename",
      label: "Rename",
      icon: "pencil",
      ...unless(!computer.online, options.onRename),
    },
    options.onIcon
      ? { id: "space-icon", label: "Icon…", icon: "grip", onSelect: options.onIcon }
      : null,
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
    ...(checkout === null ? worktreeRows(target, actions) : []),
    { type: "separator" },
    {
      id: "space-close",
      label: "Close Space",
      icon: "x",
      ...unless(!computer.online, options.onClose),
    },
    checkout === null
      ? null
      : {
          id: "space-remove-worktree",
          label: "Remove worktree…",
          icon: "trash-2",
          destructive: true,
          ...unless(!computer.online, options.onRemoveWorktree),
        },
    ...footer(
      computer.online
        ? about.filter(Boolean).join(" · ")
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

type Mark = Parameters<SidebarActions["markAgent"]>[2];

function isMarked(entry: NonNullable<SidebarAgentTarget["entry"]>, mark: Mark): boolean {
  if (mark === "pin") return entry.pinned;
  return mark === "read" ? !entry.unread : entry.snoozed;
}

/** What can be said about an agent. No row of these affects another (decision 0166). */
export function markRows(
  { coreId, terminalId, entry }: Pick<SidebarAgentTarget, "coreId" | "terminalId" | "entry">,
  actions: Pick<SidebarActions, "markAgent">,
): readonly DesktopMenuEntry[] {
  if (!entry) return [];
  const mark = (name: Mark) => () => actions.markAgent(coreId, terminalId, name);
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

/** An agent of the list (decision 0181). The menu of its tab has the same rows. */
export function agentMenu(
  target: SidebarAgentTarget,
  actions: SidebarActions,
  options: { readonly onRename: () => void; readonly onDelete: () => void },
): readonly DesktopMenuEntry[] {
  return [
    target.placed
      ? { id: "agent-rename", label: "Rename", icon: "pencil", onSelect: options.onRename }
      : null,
    ...markRows(target, actions),
    ...(canDelete(target)
      ? ([
          { type: "separator" },
          {
            id: "agent-delete",
            label: "Delete…",
            icon: "trash-2",
            destructive: true,
            onSelect: options.onDelete,
          },
        ] satisfies DesktopMenuEntry[])
      : []),
  ];
}

/** Several selected agents (decision 0182). Its rows mean all of them. */
export function agentsMenu(
  agents: readonly SidebarAgentTarget[],
  actions: SidebarActions,
  onDelete: () => void,
): readonly DesktopMenuEntry[] {
  const entries = agents.flatMap(({ entry }) => entry ?? []);
  const row = (id: string, label: string, icon: "pin" | "check" | "clock", mark: Mark) => {
    const open = entries.filter((entry) => !isMarked(entry, mark));
    return {
      id: `agents-${id}`,
      label,
      icon,
      ...(open.length > 0
        ? {
            onSelect: () => {
              for (const entry of open) actions.markAgent(entry.coreId, entry.terminalId, mark);
            },
          }
        : { disabled: true }),
    };
  };
  return [
    row("pin", "Pin", "pin", "pin"),
    row("read", "Mark as read", "check", "read"),
    row("snooze", "Remind in 1 hour", "clock", "snooze"),
    { type: "separator" },
    {
      id: "agents-delete",
      label: `Delete ${agents.length}…`,
      icon: "trash-2",
      shortcut: "mod+backspace",
      destructive: true,
      onSelect: onDelete,
    },
  ];
}

/** The head of Done, Idle and Without a tab. What works or needs you is deleted one by one. */
export function agentGroupMenu(
  group: Pick<SidebarAgentGroup, "state" | "members">,
  actions: SidebarActions,
  onDelete: (agents: readonly SidebarAgentTarget[]) => void,
): readonly DesktopMenuEntry[] {
  if (group.state !== "done" && group.state !== "idle") return [];
  const unread = group.members.filter((agent) => agent.entry?.unread);
  const deletable = group.members.filter(canDelete);
  return [
    {
      id: "group-read",
      label: "Mark all as read",
      icon: "check",
      ...(unread.length > 0
        ? {
            onSelect: () => {
              for (const agent of unread) actions.markAgent(agent.coreId, agent.terminalId, "read");
            },
          }
        : { disabled: true }),
    },
    ...(deletable.length > 0
      ? ([
          { type: "separator" },
          {
            id: "group-delete",
            label: deletable.length === 1 ? "Delete…" : `Delete all ${deletable.length}…`,
            icon: "trash-2",
            destructive: true,
            onSelect: () => onDelete(deletable),
          },
        ] satisfies DesktopMenuEntry[])
      : []),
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
