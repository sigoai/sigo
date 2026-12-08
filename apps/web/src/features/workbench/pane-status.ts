import {
  arrangeInbox,
  attentionOrder,
  partitionSnoozed,
  sameTerminalReference,
  type ControlHolder,
  type InboxEntry,
  type TerminalReference,
} from "@sigo/terminals/contract";

import { relativeElapsed } from "../../ui/index.ts";

export { waitedLabel } from "../../ui/index.ts";

// Pure calculations for pane title bars and attention bars (MainCards board, G3): the pane's Inbox
// entry, how many others are waiting, elapsed wait time, and who is in control. Counts match the
// sidebar Inbox badge: agents in "Needs you" (including visible sub-agents), excluding muted and snoozed entries.

/** Sidebar badge count: entries in "Needs you", excluding muted and snoozed entries. */
export function waitingEntries(entries: readonly InboxEntry[]): InboxEntry[] {
  return attentionOrder(arrangeInbox(partitionSnoozed(entries).entries)).filter(
    ({ mark }) => !mark.muted,
  );
}

const AGENT_LABELS: ReadonlyMap<string, string> = new Map([["claude-code", "claude"]]);

/**
 * Display name of an agent in the UI. Core forwards `status.app` verbatim: Claude Code reports
 * `claude-code`, which maps to the preset label `claude`; other values (codex, opencode, unknown)
 * display as-is. Shared by pane subtitles and Cmd+K.
 */
export function agentLabel(app: string | null): string | null {
  const name = app?.trim();
  if (!name) return null;
  return AGENT_LABELS.get(name) ?? name;
}

/** Inbox entry for this pane's terminal; undefined if the terminal has never reported status. */
export function paneEntry(
  entries: readonly InboxEntry[],
  reference: TerminalReference,
): InboxEntry | undefined {
  return entries.find((entry) => sameTerminalReference(entry.reference, reference));
}

/** Attention bar data: timestamp when the pane entered "Needs you", and count `others` in "N more need you". */
export function paneAttention(
  entries: readonly InboxEntry[],
  reference: TerminalReference,
): { since: number | null; others: number } | undefined {
  const entry = paneEntry(entries, reference);
  if (entry?.group !== "attention") return undefined;
  const others = waitingEntries(entries).filter(
    (waiting) => !sameTerminalReference(waiting.reference, reference),
  ).length;
  return { since: entry.since, others };
}

/**
 * Control holder label shown when another party is typing. Devices use their display name in the
 * Environment; `computer` renders as "This computer" on Web and "Another pane" on desktop. Falls
 * back to "Another device" when unknown.
 */
export function holderName(holder: ControlHolder | undefined, desktop: boolean): string {
  if (holder?.kind === "computer") return desktop ? "Another pane" : "This computer";
  return holder?.name?.trim() || "Another device";
}

/** "<Device> just typed". */
export function otherInputLabel(name: string): string {
  return `${name} just typed`;
}

// Pane error states copy (DeskStatePanes board): process exited, computer unreachable, another device typed.

/** "2 min ago"; under one minute is "just now", >=1h uses hours. Empty when timestamp is unknown. */
export function agoLabel(at: number | null, now: number): string {
  const span = relativeElapsed(at, now);
  if (!span) return "";
  if (span.kind === "just-now") return "just now";
  if (span.kind === "minutes") return `${span.count} min ago`;
  return `${span.count} hr ago`;
}

/** Exit bar: "Process exited · code 1 · 2 min ago"; omits code when terminated by signal. */
export function exitLabel(code: number | null, at: number | null, now: number): string {
  return ["Process exited", code === null ? "" : `code ${code}`, agoLabel(at, now)]
    .filter(Boolean)
    .join(" · ");
}

/** Shared unreachable duration phrase: "just went unreachable" or "unreachable for N min/hr". */
export function unreachableDurationLabel(since: number, now: number): string {
  const span = relativeElapsed(since, now);
  if (!span || span.kind === "just-now") return "just went unreachable";
  if (span.kind === "minutes") return `unreachable for ${span.count} min`;
  return `unreachable for ${span.count} hr`;
}

/** Unreachable bar: "vps-tokyo unreachable for 3 min · this is the view from before it went offline; the agent keeps running". */
export function lostLabel(computer: string, since: number, now: number): string {
  return `${computer} ${unreachableDurationLabel(since, now)} · this is the view from before it went offline; the agent keeps running`;
}

/** Takeover notice title: "<Device> just typed in this terminal". */
export function otherInputNoticeLabel(name: string): string {
  return `${name} just typed in this terminal`;
}

/**
 * Undelivered input echo shown when control is taken ("Your last keypress y was not delivered").
 * Echoes only short visible input (a single character or short word); omits control sequences and
 * long pasted text.
 */
export function undeliveredKey(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 8 || /\p{Cc}/u.test(value.replace(/\r$/, ""))) return undefined;
  return trimmed;
}
