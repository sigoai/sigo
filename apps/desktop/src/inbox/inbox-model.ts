import type {
  InboxBotTaskTarget,
  InboxEntrySliceVm,
  InboxGroupSliceVm,
  InboxTarget,
  InboxTerminalTarget,
  SidebarInboxSliceVm,
} from "sigo-native";

import type { DesktopMenuEntry } from "../ui/index.ts";
import { inboxTargetKey } from "./inbox-target.ts";

/** Marks the Host daemon keeps for a terminal. A Bot task has none of them. */
export type TerminalMark = "pin" | "unpin" | "read" | "unread" | "snooze" | "mute" | "unmute";

/** Canonical sidebar Inbox group order (`SIGO-1105`, `DU-004`). */
export const INBOX_GROUP_ORDER = [
  "Pinned",
  "Needs you",
  "Done",
  "In progress",
  "Idle",
  "Snoozed",
] as const;

const GROUP_RANK: ReadonlyMap<string, number> = new Map(
  INBOX_GROUP_ORDER.map((label, index) => [label, index]),
);

export interface InboxEntryRenderMeta {
  readonly entry: InboxEntrySliceVm;
  readonly key: string;
  readonly hasNextSibling: boolean;
  readonly hasRootGuide: boolean;
}

/**
 * Returns groups sorted in strict canonical order:
 * `Pinned` -> `Needs you` (incl. `Error`) -> `Done` -> `In progress` -> `Idle` -> `Snoozed`.
 */
export function sortInboxGroups(
  groups: readonly InboxGroupSliceVm[],
): readonly InboxGroupSliceVm[] {
  return [...groups].sort((a, b) => {
    const rankA = GROUP_RANK.get(a.label) ?? INBOX_GROUP_ORDER.length;
    const rankB = GROUP_RANK.get(b.label) ?? INBOX_GROUP_ORDER.length;
    if (rankA !== rankB) return rankA - rankB;
    return a.label.localeCompare(b.label);
  });
}

/**
 * Formats an entry's relative timestamp (e.g., `"Now"`, `"4m"`, `"1h"`, `"2d"`).
 * Accepts either Unix milliseconds or Unix seconds.
 */
export function formatRelativeTime(since: number, nowMs?: number): string {
  if (!Number.isFinite(since) || since <= 0) return "";
  const referenceMs = nowMs ?? Date.now();
  // Normalize seconds vs milliseconds timestamps.
  const sinceMs = since < 10_000_000_000 ? since * 1000 : since;
  const diffSec = Math.max(0, Math.floor((referenceMs - sinceMs) / 1000));
  if (diffSec < 60) return "Now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

/**
 * Computes elbow-guide metadata for a group's entry list (top-level rows + nested sub-agent
 * helper rows with `depth >= 1`).
 */
export function computeInboxTreeMeta(
  entries: readonly InboxEntrySliceVm[],
): readonly InboxEntryRenderMeta[] {
  return entries.map((entry, index) => {
    const key = inboxTargetKey(entry.target);
    const depth = entry.depth;
    if (depth <= 0) {
      return { entry, key, hasNextSibling: false, hasRootGuide: false };
    }
    let hasNextSibling = false;
    for (let j = index + 1; j < entries.length; j += 1) {
      const candidate = entries[j];
      if (!candidate || candidate.depth < depth) break;
      if (candidate.depth === depth) {
        hasNextSibling = true;
        break;
      }
    }
    let hasRootGuide = false;
    if (depth > 1) {
      for (let j = index + 1; j < entries.length; j += 1) {
        const candidate = entries[j];
        if (!candidate || candidate.depth <= 0) break;
        if (candidate.depth === 1) {
          hasRootGuide = true;
          break;
        }
      }
    }
    return { entry, key, hasNextSibling, hasRootGuide };
  });
}

/**
 * Finds the next `Needs you` (or `Error`) entry across all groups, including currently collapsed
 * groups, so the `Next` pill can auto-expand the target group before jumping.
 */
export function findNextNeedsYouTarget(
  snapshot: SidebarInboxSliceVm,
): { readonly group: string; readonly entry: InboxEntrySliceVm } | null {
  const orderedGroups = sortInboxGroups(snapshot.groups);
  for (const group of orderedGroups) {
    const match = snapshot.entries.find(
      (entry) =>
        entry.group === group.label &&
        (entry.state === "Needs you" || entry.state === "Error") &&
        !entry.snoozed,
    );
    if (match) {
      return { group: group.label, entry: match };
    }
  }
  const fallbackMatch = snapshot.entries.find(
    (entry) => (entry.state === "Needs you" || entry.state === "Error") && !entry.snoozed,
  );
  if (!fallbackMatch) return null;
  return { group: fallbackMatch.group, entry: fallbackMatch };
}

/**
 * Builds native `NSMenu` entries for an Inbox row (`SIGO-1105`, `MainInboxPins`). A Bot task only
 * offers what its Bot supports: opening it, and marking a finished task read.
 */
export function buildInboxRowMenuItems(
  entry: InboxEntrySliceVm,
  actions: {
    readonly onOpen: (target: InboxTarget) => void;
    readonly onMarkTerminal: (target: InboxTerminalTarget, action: TerminalMark) => void;
    readonly onMarkBotTaskRead: (target: InboxBotTaskTarget) => void;
  },
): DesktopMenuEntry[] {
  const { target } = entry;
  if (target.kind === "botTask") {
    return [
      {
        id: "inbox-open-bot",
        label: "Open Bot",
        icon: "bot",
        onSelect: () => actions.onOpen(target),
      },
      ...(entry.state === "Done" && entry.unread
        ? [
            {
              id: "inbox-read",
              label: "Mark as read",
              icon: "check" as const,
              onSelect: () => actions.onMarkBotTaskRead(target),
            },
          ]
        : []),
    ];
  }
  const onMark = (action: TerminalMark) => actions.onMarkTerminal(target, action);
  return [
    {
      id: entry.pinned ? "inbox-unpin" : "inbox-pin",
      label: entry.pinned ? "Unpin" : "Pin",
      icon: entry.pinned ? "pin-off" : "pin",
      onSelect: () => onMark(entry.pinned ? "unpin" : "pin"),
    },
    {
      id: entry.unread ? "inbox-read" : "inbox-unread",
      label: entry.unread ? "Mark as read" : "Mark as unread",
      icon: "check",
      onSelect: () => onMark(entry.unread ? "read" : "unread"),
    },
    {
      id: "inbox-snooze",
      label: "Remind in 1 hour",
      icon: "clock",
      onSelect: () => onMark("snooze"),
    },
    {
      id: entry.muted ? "inbox-unmute" : "inbox-mute",
      label: entry.muted ? "Unmute" : "Mute",
      icon: entry.muted ? "bell" : "bell-off",
      onSelect: () => onMark(entry.muted ? "unmute" : "mute"),
    },
  ];
}
