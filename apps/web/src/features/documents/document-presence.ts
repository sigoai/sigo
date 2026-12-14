import type { CollabRemotePresence } from "@sigo/collab/client";

// Join-order presence color assignment (`line-presence-1..4`) and relative edit timestamps (Decision 0077, ADR-0069).

export const DOCUMENT_PRESENCE_COLORS = [
  "var(--line-presence-1)",
  "var(--line-presence-2)",
  "var(--line-presence-3)",
  "var(--line-presence-4)",
] as const;

export interface DocumentPresenceEntry {
  readonly key: string;
  readonly name: string;
  readonly initial: string;
  readonly color: string;
}

export interface JoinOrderPresencePalette {
  /** Returns the stable join-order `var(--line-presence-1..4)` token for `key`. */
  colorFor(key: string): string;
}

/** Assigns `var(--line-presence-1)` through `var(--line-presence-4)` in join order, reusing after 4. */
export function createJoinOrderPresencePalette(): JoinOrderPresencePalette {
  const assigned = new Map<string, string>();
  let nextIndex = 0;
  return {
    colorFor(key: string): string {
      const existing = assigned.get(key);
      if (existing) return existing;
      const color = DOCUMENT_PRESENCE_COLORS[nextIndex % DOCUMENT_PRESENCE_COLORS.length]!;
      nextIndex += 1;
      assigned.set(key, color);
      return color;
    },
  };
}

export function presenceKeyForUser(
  user: { readonly accountId?: unknown; readonly name?: unknown } | null | undefined,
  fallbackClientId?: number,
): string {
  const accountId = typeof user?.accountId === "string" ? user.accountId.trim() : "";
  if (accountId.length > 0) return `acct:${accountId}`;
  const name = typeof user?.name === "string" ? user.name.trim() : "";
  if (name.length > 0) return `name:${name.toLowerCase()}`;
  return `client:${String(fallbackClientId ?? 0)}`;
}

export function avatarInitial(name: string): string {
  const trimmed = name.trim();
  return (trimmed[0] ?? "?").toUpperCase();
}

/** Projects remote awareness states into deduplicated header presence entries in join order. */
export function projectRemoteCollaborators(
  remoteStates: readonly CollabRemotePresence[],
  palette: JoinOrderPresencePalette,
  localAccountId: string | null,
): DocumentPresenceEntry[] {
  const seen = new Set<string>();
  const entries: DocumentPresenceEntry[] = [];
  for (const state of remoteStates) {
    if (!state.user) continue;
    const name = state.user.name.trim();
    if (!name) continue;
    if (localAccountId && state.user.accountId === localAccountId) continue;
    const key = presenceKeyForUser(state.user, state.clientId);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      key,
      name,
      initial: avatarInitial(name),
      color: palette.colorFor(key),
    });
  }
  return entries;
}

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Formats a compact relative timestamp (`just now`, `5m ago`, `2h ago`, `3d ago`, or `Dec 2`). */
export function formatRelativeEditedTime(timestamp: number, now: number): string {
  const diffMs = Math.max(0, now - timestamp);
  const diffMinutes = Math.floor(diffMs / 60_000);
  if (diffMinutes < 1) return "just now";
  if (diffMinutes < 60) return `${String(diffMinutes)}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${String(diffHours)}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${String(diffDays)}d ago`;
  const date = new Date(timestamp);
  return `${SHORT_MONTHS[date.getMonth()] ?? "Jan"} ${String(date.getDate())}`;
}
