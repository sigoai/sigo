import type { InboxEntry, QuickReplyKey } from "@sigo/terminals/contract";
import { useEffect, useRef, useState } from "react";

import { previewInboxRequest, replyInboxRequest } from "../environment-api.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { screenQuestion, sendCardReply, type CardReplyOutcome } from "./card-reply.ts";

/** Replying via Relay takes two round trips (verify and send); after pasting text, core waits ~5s to detect turn start. */
const REPLY_TIMEOUT_MS = 25_000;

export type CardReplyState = CardReplyOutcome | { kind: "idle" } | { kind: "checking" };

export interface CardReply {
  state: CardReplyState;
  /** Key currently sending or just sent; disables all reply keys while set. */
  sending: QuickReplyKey | undefined;
  /** Press a reply key: verify with the computer that the request is still active before sending; skips send if stale or verification fails. */
  reply: (key: QuickReplyKey) => void;
}

/** Inline card reply can block unsent keypresses when the environment disconnects; other fields inject test stubs. */
export interface CardReplyOptions {
  preview?: typeof previewInboxRequest;
  send?: typeof replyInboxRequest;
  connection?: EnvironmentConnection;
  timeoutMs?: number;
  connectionToken?: () => symbol | undefined;
}

/**
 * Inline reply on Inbox summary cards: sends keys directly without opening Quick reply first, triggering implicit Take control from this device (ADR-0016).
 * Keeps keys disabled after `sent` until the card remounts on turn/question change; on unconfirmed delivery, does not auto-resend and leaves checking to the user.
 */
export function useCardReply(
  service: URL,
  entry: InboxEntry,
  options: CardReplyOptions = {},
): CardReply {
  const {
    preview = previewInboxRequest,
    send = replyInboxRequest,
    connection,
    timeoutMs = REPLY_TIMEOUT_MS,
    connectionToken,
  } = options;
  const [state, setState] = useState<CardReplyState>({ kind: "idle" });
  const [sending, setSending] = useState<QuickReplyKey>();
  const inFlight = useRef(false);
  const controllers = useRef(new Set<AbortController>());
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
      for (const controller of controllers.current) controller.abort();
      controllers.current.clear();
    },
    [],
  );

  function reply(key: QuickReplyKey) {
    const request = entry.request;
    const token = connectionToken?.();
    if (inFlight.current || !request || (connectionToken && !token)) return;
    inFlight.current = true;
    setState({ kind: "checking" });
    setSending(key);
    const controller = new AbortController();
    controllers.current.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const { signal } = controller;
    void (async () => {
      let outcome: CardReplyOutcome = { kind: "unconfirmed" };
      try {
        outcome = await sendCardReply({
          environment: connection ?? relayConnectionFor(service, request.reference.environmentId),
          request,
          key,
          question: screenQuestion(entry.permission),
          signal,
          preview,
          send,
          canSend: connectionToken && (() => connectionToken() === token),
        });
      } finally {
        clearTimeout(timer);
        controllers.current.delete(controller);
      }
      if (!mounted.current) {
        inFlight.current = false;
        return;
      }
      setState(outcome);
      if (outcome.kind === "sent") {
        // Sent: keep keys disabled and show the "Sent" notice until entryKey changes and remounts.
        inFlight.current = true;
      } else {
        inFlight.current = false;
        setSending(undefined);
      }
    })();
  }

  return { state, sending, reply };
}
