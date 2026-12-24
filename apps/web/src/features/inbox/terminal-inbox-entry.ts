import {
  sameTerminalReference,
  type InboxEntry,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";

/** What a terminal's agent last reported, or undefined when it reports nothing or the Inbox has not arrived. */
export function terminalInboxEntry(
  inbox: TerminalInbox | undefined,
  reference: TerminalReference,
): InboxEntry | undefined {
  return inbox?.entries.find((entry) => sameTerminalReference(entry.reference, reference));
}
