import type {
  InboxEntrySliceVm,
  InboxEntryVm,
  InboxGroupSliceVm,
  InboxGroupVm,
  InboxSnapshotVm,
  SidebarInboxSliceVm,
} from "sigo-native";

import type { DesktopMenuEntry } from "../ui/index.ts";

export type AnyInboxEntry = InboxEntrySliceVm | InboxEntryVm;
export type AnyInboxGroup = InboxGroupSliceVm | InboxGroupVm;
export type AnyInboxSnapshot = SidebarInboxSliceVm | InboxSnapshotVm;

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
  readonly entry: AnyInboxEntry;
  readonly key: string;
  readonly hasNextSibling: boolean;
  readonly hasRootGuide: boolean;
}

/**
 * Returns groups sorted in strict canonical order:
 * `Pinned` -> `Needs you` (incl. `Error`) -> `Done` -> `In progress` -> `Idle` -> `Snoozed`.
 */
export function sortInboxGroups(groups: readonly AnyInboxGroup[]): readonly AnyInboxGroup[] {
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
  entries: readonly AnyInboxEntry[],
): readonly InboxEntryRenderMeta[] {
  return entries.map((entry, index) => {
    const key = `${entry.environmentId}:${entry.coreId}:${entry.terminalId}`;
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
 * Resolves the secondary context name shown before an Inbox entry's title (Space or Bot name).
 */
export function resolveInboxEntrySpaceName(entry: AnyInboxEntry): string {
  if ("spaceName" in entry && typeof entry.spaceName === "string" && entry.spaceName.length > 0) {
    return entry.spaceName;
  }
  return "";
}

/**
 * Finds the next `Needs you` (or `Error`) entry across all groups, including currently collapsed
 * groups, so the `Next` pill can auto-expand the target group before jumping.
 */
export function findNextNeedsYouTarget(
  snapshot: AnyInboxSnapshot,
): { readonly group: string; readonly entry: AnyInboxEntry } | null {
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
 * Builds native `NSMenu` entries for an Inbox row (`SIGO-1105`, `MainInboxPins`).
 */
export function buildInboxRowMenuItems(
  entry: AnyInboxEntry,
  onMark: (action: "pin" | "unpin" | "read" | "unread" | "snooze" | "mute" | "unmute") => void,
): DesktopMenuEntry[] {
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
