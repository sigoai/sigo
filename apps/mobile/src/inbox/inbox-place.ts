// Shared Inbox row placement and verified-open helpers for the useInbox hooks.
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";

import type { TerminalPlace } from "../terminal-link.ts";
import type { AccountInboxFeed, ComputerInbox } from "./account-inbox-feed.ts";
import { inboxEntryForReference, inboxFallbackForReference, terminalPlace } from "./inbox-view.ts";

/** Terminal subtitle uses only the actual folder basename and computer name; the header falls back to address · core. */
export function inboxPlaceOf(
  entry: InboxEntry,
  inboxes: readonly ComputerInbox[],
): TerminalPlace | undefined {
  const computer = inboxes.find(
    ({ computer: candidate }) => candidate.id === entry.reference.environmentId,
  )?.computer;
  return terminalPlace(entry, computer?.name);
}

/**
 * After verification returns only a terminal reference, look up the Inbox entry to restore title
 * and cwd; fall back to address when it is gone.
 */
export function openInboxVerified(input: {
  readonly feed: AccountInboxFeed;
  readonly reference: TerminalReference;
  readonly placeOf: (entry: InboxEntry) => TerminalPlace | undefined;
  readonly openTerminal: (
    reference: TerminalReference,
    title?: string,
    place?: TerminalPlace,
  ) => void;
}): void {
  const snapshot = input.feed.snapshot();
  const status = snapshot.find(({ computer }) => computer.id === input.reference.environmentId);
  // Before initial subscription settles, standalone verification may still open the terminal; if known offline, refused, or failed, stay in Inbox.
  if (status && (!status.computer.online || status.refused || status.failure)) return;
  const entry = inboxEntryForReference(snapshot, input.reference);
  if (entry) return input.openTerminal(entry.reference, entry.title, input.placeOf(entry));
  const fallback = inboxFallbackForReference(snapshot, input.reference);
  if (fallback) return input.openTerminal(fallback.reference, fallback.title);
  input.openTerminal(input.reference);
}
