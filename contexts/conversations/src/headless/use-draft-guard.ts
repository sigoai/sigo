import { useEffect, useRef, useState } from "react";

import type { ConversationSendOptions, ConversationSendOutcome } from "../client.ts";
import type { ConversationSendFailure } from "../contract.ts";

export type DraftGuardSend = (
  text: string,
  options?: ConversationSendOptions,
) => Promise<ConversationSendOutcome>;

interface PendingDraftConflict<Payload> {
  readonly draft: string;
  readonly text: string;
  readonly payload: Payload | undefined;
  readonly resolve: (sent: boolean) => void;
}

export interface UseDraftGuardOptions<Payload = undefined> {
  readonly send: DraftGuardSend;
  readonly onTerminal: () => void;
  readonly onFailure: (reason: ConversationSendFailure) => void;
  readonly onSent?: ((payload: Payload | undefined) => void) | undefined;
  /** Defer `onTerminal` by one macrotask so the composer can restore and persist the pending message first. */
  readonly deferOpenTerminal?: boolean | undefined;
}

export interface DraftGuardState<Payload = undefined> {
  readonly draft: string | undefined;
  readonly replacing: boolean;
  readonly send: (text: string, payload?: Payload) => Promise<boolean>;
  readonly replace: () => Promise<void>;
  readonly openTerminal: () => void;
  readonly cancel: () => void;
}

function sendOutcomeReason(
  outcome: Exclude<ConversationSendOutcome, "sent">,
): ConversationSendFailure {
  return typeof outcome === "string" ? outcome : outcome.reason;
}

/**
 * Shared headless state machine for Chat draft-protection confirmation across Web, Desktop, and
 * Mobile (ADR-0086, SIGO-1037, revised decision 0119 §8).
 *
 * When sending returns `{ reason: "has_draft", draft }`, suspends the send promise until the user
 * chooses "Replace and send", "Open terminal", or cancels. After an unmount nobody can choose: a
 * waiting message settles as not sent, a conflict that arrives later is a failure like any other,
 * and a replacement already on its way still settles with its own outcome.
 */
export function useDraftGuard<Payload = undefined>({
  send,
  onTerminal,
  onFailure,
  onSent,
  deferOpenTerminal = false,
}: UseDraftGuardOptions<Payload>): DraftGuardState<Payload> {
  const [conflict, setConflict] = useState<PendingDraftConflict<Payload>>();
  const [replacing, setReplacing] = useState(false);
  const conflictRef = useRef<PendingDraftConflict<Payload> | undefined>(undefined);
  const replacingRef = useRef(false);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (openTimerRef.current !== undefined) {
        clearTimeout(openTimerRef.current);
        openTimerRef.current = undefined;
      }
      if (replacingRef.current) return;
      conflictRef.current?.resolve(false);
      conflictRef.current = undefined;
    };
  }, []);

  async function sendMessage(text: string, payload?: Payload): Promise<boolean> {
    const outcome = await send(text);
    if (outcome === "sent") {
      onSent?.(payload);
      return true;
    }
    if (typeof outcome !== "string" && mountedRef.current) {
      return new Promise<boolean>((resolve) => {
        conflictRef.current?.resolve(false);
        const next: PendingDraftConflict<Payload> = {
          draft: outcome.draft,
          text,
          payload,
          resolve,
        };
        conflictRef.current = next;
        setConflict(next);
      });
    }
    onFailure(sendOutcomeReason(outcome));
    return false;
  }

  function replace(): Promise<void> {
    const active = conflictRef.current;
    if (!active || replacingRef.current) return Promise.resolve();
    replacingRef.current = true;
    setReplacing(true);
    return send(active.text, { replaceDraft: true }).then(
      (outcome) => {
        replacingRef.current = false;
        setReplacing(false);
        conflictRef.current = undefined;
        setConflict(undefined);
        if (outcome === "sent") {
          onSent?.(active.payload);
          active.resolve(true);
          return;
        }
        onFailure(sendOutcomeReason(outcome));
        active.resolve(false);
      },
      (error: unknown) => {
        replacingRef.current = false;
        setReplacing(false);
        conflictRef.current = undefined;
        setConflict(undefined);
        active.resolve(false);
        throw error;
      },
    );
  }

  function openTerminal() {
    const active = conflictRef.current;
    if (!active || replacingRef.current) return;
    conflictRef.current = undefined;
    setConflict(undefined);
    active.resolve(false);
    if (deferOpenTerminal) {
      if (openTimerRef.current !== undefined) clearTimeout(openTimerRef.current);
      openTimerRef.current = setTimeout(() => {
        openTimerRef.current = undefined;
        onTerminal();
      }, 0);
      return;
    }
    onTerminal();
  }

  function cancel() {
    const active = conflictRef.current;
    if (!active || replacingRef.current) return;
    conflictRef.current = undefined;
    setConflict(undefined);
    active.resolve(false);
  }

  return {
    draft: conflict?.draft,
    replacing,
    send: sendMessage,
    replace,
    openTerminal,
    cancel,
  };
}
