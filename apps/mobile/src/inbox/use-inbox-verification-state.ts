import {
  sameTerminalReference,
  type InboxEntry,
  type TerminalReference,
} from "@sigo/terminals/contract";
import type { InboxRequest } from "@sigo/terminals/contract";
// Inbox verification state: waits for a pushed reply's computer, then resolves the entry before opening it.
import { useState } from "react";

import type { TerminalPlace } from "../terminal-link.ts";
import type { AccountInboxFeed, ComputerInbox } from "./account-inbox-feed.ts";
import { inboxEntryForReference, inboxFallbackForReference, terminalPlace } from "./inbox-view.ts";
import { useVerification, type InboxVerification } from "./use-inbox-verification.ts";

export function useInboxVerificationState({
  service,
  inboxes,
  feed,
  initialVerification,
  openTerminal,
}: {
  readonly service: URL;
  readonly inboxes: readonly ComputerInbox[];
  readonly feed: AccountInboxFeed;
  readonly initialVerification: InboxVerification | undefined;
  readonly openTerminal: (
    reference: TerminalReference,
    title?: string,
    place?: TerminalPlace,
  ) => void;
}) {
  /** Open Quick reply: triggered by long-pressing a Needs you entry or from a notification. */
  const [replying, setReplying] = useState<{ entry: InboxEntry; request: InboxRequest }>();
  /** Notification wants to open Quick reply; wait for that computer's Inbox to arrive before finding the entry. */
  const [pendingReply, setPendingReply] = useState(
    initialVerification?.reply ? initialVerification : undefined,
  );

  function placeOf(entry: InboxEntry) {
    const computer = inboxes.find(
      ({ computer: candidate }) => candidate.id === entry.reference.environmentId,
    )?.computer;
    return terminalPlace(entry, computer?.name);
  }

  /** After verification returns only a terminal reference, restore title and cwd; fall back to address. */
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

  const verification = useVerification(
    service,
    initialVerification?.reply ? undefined : initialVerification,
    openVerified,
  );

  if (pendingReply?.reply) {
    const { environmentId, reply } = pendingReply;
    const computer = inboxes.find(({ computer }) => computer.id === environmentId);
    if (computer?.inbox || computer?.refused) {
      setPendingReply(undefined);
      const entry = computer.inbox?.entries.find(({ reference }) =>
        sameTerminalReference(reference, reply.reference),
      );
      // Terminal is gone: fall back to verification to explain why.
      if (entry) setReplying({ entry, request: reply });
      else verification.verify({ environmentId, target: { request: reply } });
    }
  }

  return { verification, replying, setReplying };
}
