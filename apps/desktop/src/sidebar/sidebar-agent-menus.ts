import { GROUP_BY, GROUP_BY_LABELS } from "@sigo/commands/agent-groups";
import type { OperationApprovalSliceVm } from "sigo-native";

import { mapOperationApprovalSlice } from "../inbox/index.ts";
import { loanRow } from "../lending/index.ts";
import type { DesktopMenuEntry } from "../ui/index.ts";
import type { InboxMark, SidebarActions } from "./sidebar-actions.ts";
import type { SidebarAgentGroup, SidebarSort } from "./sidebar-agent-groups.ts";
import { canDelete, type SidebarAgentTarget } from "./sidebar-row.ts";

/** What can be said about an agent. No row of these affects another (decision 0166). */
export function markRows(
  { target, entry }: Pick<SidebarAgentTarget, "target" | "entry">,
  actions: Pick<SidebarActions, "markAgent" | "lend" | "takeBack">,
): readonly DesktopMenuEntry[] {
  // What a Bot works on is marked by its Bot.
  if (!entry || target.kind !== "terminal") return [];
  const mark = (name: InboxMark) => () => actions.markAgent(target, name);
  return [
    entry.attention.pinned
      ? { id: "agent-unpin", label: "Unpin", icon: "pin-off", onSelect: mark("unpin") }
      : { id: "agent-pin", label: "Pin", icon: "pin", onSelect: mark("pin") },
    {
      id: "agent-unread",
      label: "Mark as unread",
      icon: "check",
      ...(entry.unread ? { disabled: true } : { onSelect: mark("unread") }),
    },
    entry.attention.snoozed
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
      label: entry.attention.muted ? "Unmute" : "Mute (push only)",
      icon: entry.attention.muted ? "bell" : "bell-off",
      onSelect: mark(entry.attention.muted ? "unmute" : "mute"),
    },
    loanRow(entry, actions),
  ];
}

/** What a request from outside a terminal asks, with its two answers. Only this row can take them. */
export function requestMenu(
  request: OperationApprovalSliceVm,
  actions: SidebarActions,
): readonly DesktopMenuEntry[] {
  const { action, fromComputer, targetComputer } = mapOperationApprovalSlice(request);
  return [
    { id: "request-action", label: action, disabled: true },
    { id: "request-from", label: `From ${fromComputer}, target ${targetComputer}`, disabled: true },
    { type: "separator" },
    {
      id: "request-approve",
      label: "Approve",
      icon: "check",
      onSelect: () => actions.decideApproval(request, "approve"),
    },
    {
      id: "request-decline",
      label: "Decline",
      icon: "x",
      onSelect: () => actions.decideApproval(request, "decline"),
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

function isMarked(entry: NonNullable<SidebarAgentTarget["entry"]>, mark: InboxMark): boolean {
  if (mark === "pin") return entry.attention.pinned;
  return mark === "read" ? !entry.unread : entry.attention.snoozed;
}

/** Several selected agents (decision 0184). Its rows mean all of them. */
export function agentsMenu(
  agents: readonly SidebarAgentTarget[],
  actions: SidebarActions,
  onDelete: () => void,
): readonly DesktopMenuEntry[] {
  const row = (id: string, label: string, icon: "pin" | "check" | "clock", mark: InboxMark) => {
    const open = agents.flatMap(({ target, entry }) =>
      target.kind === "terminal" && entry && !isMarked(entry, mark) ? [target] : [],
    );
    return {
      id: `agents-${id}`,
      label,
      icon,
      ...(open.length > 0
        ? {
            onSelect: () => {
              for (const target of open) actions.markAgent(target, mark);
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
  if (group.members.length === 0) return [];
  const unread = group.members.flatMap(({ target, entry }) =>
    target.kind === "terminal" && entry?.unread ? [target] : [],
  );
  const deletable = group.members.filter(canDelete);
  return [
    {
      id: "group-read",
      label: "Mark all as read",
      icon: "check",
      ...(unread.length > 0
        ? {
            onSelect: () => {
              for (const target of unread) actions.markAgent(target, "read");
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

/** What the groups of `Agents` are. The button that opens it has the icon of the choice. */
export function groupByMenu(
  sort: SidebarSort,
  onPick: (sort: SidebarSort) => void,
): readonly DesktopMenuEntry[] {
  const choice = (of: SidebarSort, icon: "states" | "grip") => ({
    id: `group-by-${of}`,
    label: GROUP_BY_LABELS[of],
    icon,
    checked: sort === of,
    onSelect: () => onPick(of),
  });
  return [
    { id: "group-by", label: GROUP_BY, disabled: true },
    choice("need", "states"),
    choice("space", "grip"),
  ];
}
