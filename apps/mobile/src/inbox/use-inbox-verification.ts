import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import type { InboxTarget } from "@sigo/notifications/contract";
import { openProtoInboxFromPush } from "@sigo/notifications/proto";
import type { InboxRequest, TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { refusalMessages } from "../account/computer-screen.tsx";
import { AccessRefused } from "../environment/join.ts";
import { relayConnectionFor } from "../environment/relay.ts";

// Inbox request verification (since SIGO-204): tapping a notification or blocked entry first confirms with that computer that the request is still active
// before opening the terminal. Verification may lag behind the user's next action; cancel on leave so a late result cannot navigate away
// from a newly opened terminal (SIGO-202 A5).

const messages = {
  handled: "This request has already been handled.",
  superseded: "This request was superseded by a newer request.",
  unverifiable: "Could not verify the original request. Open the terminal from Inbox to check.",
  terminal_unavailable: "The original terminal has ended or is no longer available.",
  core_unavailable: "Could not reach this core right now. Please try again.",
};

/**
 * Request to verify: triggered by tapping a notification or a blocked entry. When `reply` is set, opens Quick reply for this request
 * instead of the terminal (lock-screen action stale/unconfirmed, or pre-Android 12 entering the app to confirm the key).
 */
export interface InboxVerification {
  environmentId: string;
  target: InboxTarget;
  reply?: InboxRequest;
}

export function verificationFailure(error: unknown) {
  if (error instanceof AccessRefused) return refusalMessages[error.reason];
  if (isDaemonRpcError(error) && error.status === StatusCode.NOT_FOUND)
    return "This notification is no longer valid.";
  return "Could not verify this request right now. Please try again.";
}

/** Verify request: open the terminal if still active, otherwise show the reason. Call `cancel` when leaving or navigating elsewhere. */
export function useVerification(
  service: URL,
  initial: InboxVerification | undefined,
  openTerminal: (reference: TerminalReference) => void,
) {
  const [verifying, setVerifying] = useState(initial);
  const [notice, setNotice] = useState<{ text: string; failed: boolean }>();
  const active = useRef<AbortController | undefined>(undefined);
  const navigate = useEffectEvent(openTerminal);
  useEffect(() => {
    if (!verifying) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const { rpc } = relayConnectionFor(service, verifying.environmentId);
    openProtoInboxFromPush(rpc, verifying.target, signal)
      .then(
        (result) => {
          if (signal.aborted) return;
          if (result.status === "current") navigate(result.reference);
          else setNotice({ text: messages[result.status], failed: false });
        },
        (error: unknown) => {
          if (!signal.aborted) setNotice({ text: verificationFailure(error), failed: true });
        },
      )
      .finally(() => {
        if (active.current === controller) active.current = undefined;
        // Do not clear if a newer verification started in the meantime.
        if (!signal.aborted)
          setVerifying((current) => (current === verifying ? undefined : current));
      });
    return () => controller.abort();
  }, [service, verifying]);
  return {
    verifying: verifying !== undefined,
    notice,
    verify(next: InboxVerification) {
      setNotice(undefined);
      setVerifying(next);
    },
    /** User opened another terminal / Quick reply: cancel in-flight verification so a late result does not navigate. */
    cancel() {
      active.current?.abort();
      active.current = undefined;
      setVerifying(undefined);
    },
  };
}
