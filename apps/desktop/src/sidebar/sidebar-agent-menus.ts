import type { OperationApprovalSliceVm } from "sigo-native";

import { mapOperationApprovalSlice } from "../inbox/index.ts";
import type { DesktopMenuEntry } from "../ui/index.ts";
import type { InboxMark, SidebarActions } from "./sidebar-actions.ts";
import type { SidebarAgentGroup } from "./sidebar-agent-groups.ts";
import { canEnd, type SidebarAgentTarget } from "./sidebar-row.ts";

/** What can be said about an agent. No row of these affects another (decision 0166). */
export function markRows(
  { target, entry }: Pick<SidebarAgentTarget, "target" | "entry">,
  actions: Pick<SidebarActions, "markAgent">,
): readonly DesktopMenuEntry[] {
  // What a Bot works on is marked by its Bot.
  if (!entry || target.kind !== "terminal") return [];
  const mark = (name: InboxMark) => () => actions.markAgent(target, name);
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
  options: { readonly onRename: () => void; readonly onEnd: () => void },
): readonly DesktopMenuEntry[] {
  return [
    target.placed
      ? { id: "agent-rename", label: "Rename", icon: "pencil", onSelect: options.onRename }
      : null,
    ...markRows(target, actions),
    ...(canEnd(target)
      ? ([
          { type: "separator" },
          {
            id: "agent-end",
            label: "End…",
            icon: "square",
            destructive: true,
            onSelect: options.onEnd,
          },
        ] satisfies DesktopMenuEntry[])
      : []),
  ];
}

/** The head of Done and Idle. What works or needs you is ended one by one. */
export function agentGroupMenu(
  group: Pick<SidebarAgentGroup, "state" | "members">,
  actions: SidebarActions,
  onEnd: (agents: readonly SidebarAgentTarget[]) => void,
): readonly DesktopMenuEntry[] {
  if (group.state !== "done" && group.state !== "idle") return [];
  const unread = group.members.flatMap(({ target, entry }) =>
    target.kind === "terminal" && entry?.unread ? [target] : [],
  );
  const ending = group.members.filter(canEnd);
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
    ...(ending.length > 0
      ? ([
          { type: "separator" },
          {
            id: "group-end",
            label: ending.length === 1 ? "End…" : `End all ${ending.length}…`,
            icon: "square",
            destructive: true,
            onSelect: () => onEnd(ending),
          },
        ] satisfies DesktopMenuEntry[])
      : []),
  ];
}
