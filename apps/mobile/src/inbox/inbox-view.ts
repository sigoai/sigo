import {
  arrangeInbox,
  attentionOrder,
  partitionSnoozed,
  sameTerminalReference,
  type Handoff,
  type InboxEntry,
  type InboxSection,
  type InboxTerminal,
  type TerminalReference,
} from "@sigo/terminals/contract";

import type { TerminalPlace } from "../terminal-link.ts";
import type { AccountComputer, ComputerInbox } from "./account-inbox-feed.ts";

// Mobile Inbox view model: merges Inboxes across computers into one grouped list (reusing `arrangeInbox` from terminals
// for group mapping and helper nesting so clients do not re-map), filters by top computer selector, and formats row durations, kinds, and captions.

/** Top filter: all computers or a single computer. */
export type ComputerFilter = { kind: "all" } | { kind: "computer"; id: string };

/** Degraded fallback for a computer with no agent-reported entries: lists live terminals for direct opening. */
export interface DegradedComputer {
  computer: AccountComputer;
  terminals: InboxTerminal[];
}

export interface AccountInboxView {
  sections: InboxSection[];
  offline: OfflineInbox[];
  unreachable: ComputerInbox[];
  /** Snoozed entries: excluded from groups and tucked into a collapsible row; the environment returns them to unread when due. */
  snoozed: InboxEntry[];
  /** Entry owner computers: name and offline flag (entries remain visible and marked offline when disconnected). */
  computers: ReadonlyMap<string, { name: string; offline: boolean }>;
  degraded: DegradedComputer[];
  /** Computers that refused this device and stopped auto-reconnecting. */
  refused: { computer: AccountComputer; reason: string }[];
  /** Online computers still waiting for their initial snapshot; UI shows loading while no computers have data. */
  loading: number;
  /** Count of Needs you entries (unfiltered, used for bottom tab badge); muted and snoozed entries are excluded. */
  attention: number;
  /** Top handoff card: most recently left handoff among online computers within the active filter; offline computers are omitted (unreachable). */
  handoff: { handoff: Handoff; computer: AccountComputer } | undefined;
}

interface OfflineInbox {
  computer: AccountComputer;
  rows: InboxSection["rows"];
  snoozed: InboxSection["rows"];
}

export function isOffline({ computer, connected, refused }: ComputerInbox): boolean {
  return !computer.online || !connected || !!refused;
}

export function connectionMessage(
  { computer, inbox, failure }: ComputerInbox,
  now: number,
): string {
  const seen = !computer.online && computer.lastSeenAt ? computer.lastSeenAt.getTime() : null;
  const span = elapsedSpan(seen ?? failure?.disconnectedAt ?? null, now);
  const activity = seen !== null ? "Last online" : "Disconnected";
  const time = !span
    ? ""
    : span.kind === "just-now"
      ? `${activity} just now. `
      : `${activity} ${formatElapsedSpan(span)} ago. `;
  const snapshot = !inbox
    ? "No previous Inbox state available. "
    : inbox.entries.length === 0
      ? "No agent status was reported before disconnecting. "
      : "";
  return `${time}${snapshot}Inbox updates automatically once reconnected.`;
}

function offlineInbox({ computer, inbox }: ComputerInbox): OfflineInbox[] {
  const { entries, snoozed } = partitionSnoozed(inbox?.entries ?? []);
  if (!entries.length && !snoozed.length) return [];
  return [
    {
      computer,
      rows: arrangeInbox(entries).flatMap(({ rows }) => rows),
      snoozed: snoozed.map((entry) => ({ entry, helpers: [] })),
    },
  ];
}

export function accountInboxView(
  inboxes: readonly ComputerInbox[],
  filter: ComputerFilter,
): AccountInboxView {
  const computers = new Map<string, { name: string; offline: boolean }>();
  for (const inbox of inboxes)
    computers.set(inbox.computer.id, { name: inbox.computer.name, offline: isOffline(inbox) });
  const attention = waitingEntries(inboxes).length;
  const shown = inboxes.filter(
    ({ computer }) => filter.kind === "all" || computer.id === filter.id,
  );
  const { entries, snoozed } = partitionSnoozed(
    shown.flatMap((inbox) => (isOffline(inbox) ? [] : (inbox.inbox?.entries ?? []))),
  );
  const disconnected = shown.filter((inbox) => !inbox.refused && isOffline(inbox));
  return {
    sections: arrangeInbox(entries),
    offline: disconnected.flatMap(offlineInbox),
    unreachable: disconnected.filter(
      ({ computer, inbox, failure }) => !computer.online || !!inbox || !!failure,
    ),
    snoozed,
    computers,
    degraded: shown.flatMap((inbox) =>
      !isOffline(inbox) && inbox.inbox?.fallback
        ? [{ computer: inbox.computer, terminals: inbox.inbox.fallback }]
        : [],
    ),
    refused: shown.flatMap(({ computer, refused }) =>
      refused ? [{ computer, reason: refused }] : [],
    ),
    loading: shown.filter(
      ({ computer, inbox, refused, failure }) => computer.online && !inbox && !refused && !failure,
    ).length,
    attention,
    handoff: latestHandoff(shown),
  };
}

/** What waits for the person on the computers that can be reached, the most urgent first. */
function waitingEntries(inboxes: readonly ComputerInbox[]): InboxEntry[] {
  const entries = inboxes.flatMap((inbox) =>
    isOffline(inbox) ? [] : (inbox.inbox?.entries ?? []),
  );
  return attentionOrder(arrangeInbox(partitionSnoozed(entries).entries)).filter(
    ({ mark }) => !mark.muted,
  );
}

/** What waits for the person after they answered in `current`. */
export function nextWaiting(
  inboxes: readonly ComputerInbox[],
  current: TerminalReference,
): InboxEntry | undefined {
  return waitingEntries(inboxes).find(
    ({ reference }) => !sameTerminalReference(reference, current),
  );
}

function latestHandoff(
  inboxes: readonly ComputerInbox[],
): { handoff: Handoff; computer: AccountComputer } | undefined {
  let latest: { handoff: Handoff; computer: AccountComputer } | undefined;
  for (const inbox of inboxes) {
    const handoff = inbox.inbox?.handoff;
    if (!handoff || isOffline(inbox)) continue;
    if (!latest || handoff.leftAt > latest.handoff.leftAt)
      latest = { handoff, computer: inbox.computer };
  }
  return latest;
}

/** Reset filter to all computers if the selected computer is no longer in the account. */
export function effectiveFilter(
  filter: ComputerFilter,
  inboxes: readonly ComputerInbox[],
): ComputerFilter {
  return filter.kind === "computer" && !inboxes.some(({ computer }) => computer.id === filter.id)
    ? { kind: "all" }
    : filter;
}

export type ElapsedSpan =
  | { readonly kind: "just-now" }
  | { readonly kind: "minutes"; readonly count: number }
  | { readonly kind: "hours"; readonly count: number }
  | { readonly kind: "days"; readonly count: number };

/** Structured elapsed time for numeric control-flow branching without matching formatted text. */
export function elapsedSpan(since: number | null, now: number): ElapsedSpan | null {
  if (since === null) return null;
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return { kind: "just-now" };
  if (minutes < 60) return { kind: "minutes", count: minutes };
  if (minutes < 24 * 60) return { kind: "hours", count: Math.floor(minutes / 60) };
  return { kind: "days", count: Math.floor(minutes / (24 * 60)) };
}

export function formatElapsedSpan(span: Exclude<ElapsedSpan, { kind: "just-now" }>): string {
  if (span.kind === "minutes") return `${span.count} min`;
  if (span.kind === "hours") return `${span.count} hr`;
  return span.count === 1 ? "1 day" : `${span.count} days`;
}

/**
 * Elapsed waiting duration shown on Inbox summary cards.
 * Omitted when `status_ms` is absent.
 */
export function elapsed(since: number | null, now: number): string {
  const span = elapsedSpan(since, now);
  if (!span) return "";
  if (span.kind === "just-now") return "just now";
  return formatElapsedSpan(span);
}

const KINDS: Record<string, string> = {
  permission: "Permission",
  question: "Question",
  auth: "Sign-in",
};

/** Tag for Needs you entries: maps known blocked kinds, keeps unknown kinds verbatim, labels error as Error. */
export function kindLabel(entry: InboxEntry): string | undefined {
  if (entry.state === "error") return "Error";
  if (entry.state !== "needs_you") return undefined;
  return entry.kind ? (KINDS[entry.kind] ?? entry.kind) : "Waiting for reply";
}

/** What an entry that needs you asks, with the command it wants to run. */
export function askSummary(entry: InboxEntry): string | null {
  if (entry.permission) {
    return entry.permission.command
      ? `${entry.permission.question} · ${entry.permission.command}`
      : entry.permission.question;
  }
  return entry.message;
}

/** Last path segment of the foreground process cwd: core lacks terminal-to-Space mapping, so mobile mirrors Web/desktop sidebar by using folder name. */
export function folderName(cwd: string | null): string {
  return cwd?.split("/").findLast(Boolean) ?? "";
}

/** Look up the Inbox entry by terminal reference after verification so the header keeps its real title and cwd. */
export function inboxEntryForReference(
  inboxes: readonly ComputerInbox[],
  reference: TerminalReference,
): InboxEntry | undefined {
  for (const { inbox } of inboxes) {
    const entry = inbox?.entries.find((candidate) =>
      sameTerminalReference(candidate.reference, reference),
    );
    if (entry) return entry;
  }
  return undefined;
}

/** Same lookup as above, but for degraded terminals that lack Inbox state and only expose a title. */
export function inboxFallbackForReference(
  inboxes: readonly ComputerInbox[],
  reference: TerminalReference,
): InboxTerminal | undefined {
  for (const { inbox } of inboxes) {
    const terminal = inbox?.fallback?.find((candidate) =>
      sameTerminalReference(candidate.reference, reference),
    );
    if (terminal) return terminal;
  }
  return undefined;
}

/** Context for terminal screen subtitle: cwd basename + computer name; omit when cwd is absent rather than faking (header falls back to address · core). */
export function terminalPlace(
  entry: InboxEntry,
  computerName: string | undefined,
): TerminalPlace | undefined {
  const folder = folderName(entry.cwd);
  if (!folder) return undefined;
  return { folder, ...(computerName ? { computer: computerName } : {}) };
}

function entryMetaParts(
  entry: InboxEntry,
  helpers: number,
  computerName: string | undefined,
): string[] {
  return [
    folderName(entry.cwd),
    helpers > 0 ? (helpers === 1 ? "1 helper" : `${helpers} helpers`) : "",
    entry.progress === null ? "" : `${entry.progress}%`,
    computerName ?? "",
  ];
}

/** Metadata line for an entry: folder · helper count · computer name (with Offline suffix when applicable). */
export function entryMeta(
  entry: InboxEntry,
  helpers: number,
  computer: { name: string; offline: boolean } | undefined,
): string {
  return [...entryMetaParts(entry, helpers, computer?.name), computer?.offline ? "Offline" : ""]
    .filter(Boolean)
    .join(" · ");
}

/** Metadata line for an offline snapshot row inside a computer's offline section: status · folder · helper count · computer name. */
export function offlineEntryMeta(
  entry: InboxEntry,
  helpers: number,
  computerName: string | undefined,
  statusLabel: string,
): string {
  return [statusLabel, ...entryMetaParts(entry, helpers, computerName)].filter(Boolean).join(" · ");
}

/** Space represented by the tile: cwd folder name, or title when unavailable; determines both letter and color. */
export function tileName(entry: InboxEntry): string {
  return folderName(entry.cwd) || entry.title;
}

/** Leading tile character: first code point of the folder name (or title); design boards use Space initials, but core has no Space metadata. */
export function tileLetter(entry: InboxEntry): string {
  const first = tileName(entry).codePointAt(0);
  return first === undefined ? "" : String.fromCodePoint(first).toUpperCase();
}
