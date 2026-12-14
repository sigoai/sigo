// Inbox row actions: connect check, marks, approval decisions, open, quick reply, and show-in-Spaces.
import type {
  InboxEntry,
  InboxMarkAction,
  InboxRequest,
  OperationApproval,
  OperationApprovalDecision,
  TerminalReference,
} from "@sigo/terminals/contract";

import { decideOperationApproval, markInboxEntry } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import type { AccountInboxFeed, ComputerInbox } from "./account-inbox-feed.ts";
import type { InlineQuickReply } from "./inbox-screen.tsx";
import { inboxEntryForReference, inboxFallbackForReference, terminalPlace } from "./inbox-view.ts";
import type { useVerification } from "./use-inbox-verification.ts";

export function useInboxActions({
  service,
  feed,
  inboxes,
  verification,
  openTerminal,
  showInSpaces,
  onInlineReply,
  computers,
  setReplying,
  setMarkFailed,
}: {
  readonly service: URL;
  readonly feed: AccountInboxFeed;
  readonly inboxes: readonly ComputerInbox[];
  readonly verification: ReturnType<typeof useVerification>;
  readonly openTerminal: (
    reference: TerminalReference,
    title?: string,
    place?: TerminalPlace,
  ) => void;
  readonly showInSpaces: (computer: { id: string; name: string }) => void;
  readonly onInlineReply: ((reply: InlineQuickReply) => void) | undefined;
  readonly computers: ReadonlyMap<string, { readonly name: string }>;
  readonly setReplying: (
    reply: { readonly entry: InboxEntry; readonly request: InboxRequest } | undefined,
  ) => void;
  readonly setMarkFailed: (failed: boolean) => void;
}) {
  function isConnected(reference: TerminalReference): boolean {
    return !!feed.connectionToken(reference.environmentId);
  }

  function decide(approval: OperationApproval, decision: OperationApprovalDecision) {
    const environmentId = approval.terminal.environmentId;
    const token = feed.connectionToken(environmentId);
    return decideOperationApproval(
      relayConnectionFor(service, environmentId),
      approval.id,
      decision,
      () => !!token && feed.connectionToken(environmentId) === token,
    );
  }

  /** Send a mark once; show a notice on failure without optimistically mutating local style (the computer is source of truth). */
  function mark(entry: InboxEntry, action: InboxMarkAction, quiet = false) {
    const token = feed.connectionToken(entry.reference.environmentId);
    if (!token) return;
    setMarkFailed(false);
    markInboxEntry(
      relayConnectionFor(service, entry.reference.environmentId),
      entry,
      action,
      AbortSignal.timeout(15_000),
      () => feed.connectionToken(entry.reference.environmentId) === token,
    ).catch(() => {
      if (!quiet) setMarkFailed(true);
    });
  }

  /** Terminal subtitle uses only actual folder basename and computer name; if cwd is missing, the header falls back to address · core. */
  function placeOf(entry: InboxEntry) {
    const computer = inboxes.find(
      ({ computer: candidate }) => candidate.id === entry.reference.environmentId,
    )?.computer;
    return terminalPlace(entry, computer?.name);
  }

  /** After verification returns only a terminal reference, look up the Inbox entry to restore title and cwd; fall back to address if not found. */
  function openVerified(reference: TerminalReference) {
    const snapshot = feed.snapshot();
    const status = snapshot.find(({ computer }) => computer.id === reference.environmentId);
    // Before initial subscription settles, standalone verification may still open the terminal; if known offline, refused, or failed, stay in Inbox.
    if (status && (!status.computer.online || status.refused || status.failure)) return;
    const entry = inboxEntryForReference(snapshot, reference);
    if (entry) return openTerminal(entry.reference, entry.title, placeOf(entry));
    const fallback = inboxFallbackForReference(snapshot, reference);
    if (fallback) return openTerminal(fallback.reference, fallback.title);
    openTerminal(reference);
  }

  function open(entry: InboxEntry) {
    if (!isConnected(entry.reference)) return;
    // Mark read on tap; if saving fails, still open the terminal and retry on next tap.
    if (!entry.mark.read && entry.group !== "done") mark(entry, "read", true);
    if (entry.state !== "blocked") {
      // User switched to another terminal: cancel in-flight verification so a late result cannot hijack navigation (SIGO-202 A5).
      verification.cancel();
      return openTerminal(entry.reference, entry.title, placeOf(entry));
    }
    verification.verify({
      environmentId: entry.reference.environmentId,
      target: entry.request ? { request: entry.request } : { terminal: entry.reference },
    });
  }

  function openDirect(entry: InboxEntry) {
    if (!isConnected(entry.reference)) return;
    verification.cancel();
    openTerminal(entry.reference, entry.title, placeOf(entry));
  }

  function quickReply(entry: InboxEntry) {
    if (!entry.request || !isConnected(entry.reference)) return;
    verification.cancel();
    if (!onInlineReply) return setReplying({ entry, request: entry.request });
    const computer = computers.get(entry.reference.environmentId);
    onInlineReply({
      feed,
      entry,
      request: entry.request,
      computerName: computer?.name ?? "",
      onMark: (action) => mark(entry, action),
      onShowInSpaces: () =>
        showInSpaces({ id: entry.reference.environmentId, name: computer?.name ?? "" }),
    });
  }

  function showEntryInSpaces(entry: InboxEntry) {
    verification.cancel();
    const computer = computers.get(entry.reference.environmentId);
    showInSpaces({ id: entry.reference.environmentId, name: computer?.name ?? "" });
  }

  return {
    isConnected,
    decide,
    mark,
    placeOf,
    openVerified,
    open,
    openDirect,
    quickReply,
    showEntryInSpaces,
  };
}
