import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { openInboxFromPush } from "@sigo/notifications/client";
import type { InboxTarget } from "@sigo/notifications/contract";
import type { InboxRequest, TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { refusalMessages } from "../account/refusal-messages.ts";
import { AccessRefused } from "../environment/join.ts";
import { relayConnectionFor } from "../environment/relay.ts";

// Asks the computer which terminal a notification is about, when the notification does not name it, or what became of a
// request that is not in its Inbox. The answer may lag behind the user's next action; cancel on leave so a late result
// cannot navigate away from a newly opened terminal (SIGO-202 A5).

const messages = {
  handled: "This request has already been handled.",
  superseded: "This request was superseded by a newer request.",
  unverifiable: "Could not verify the original request. Open the terminal from Inbox to check.",
  terminal_unavailable: "The original terminal has ended or is no longer available.",
  core_unavailable: "Could not reach this core right now. Please try again.",
};

/**
 * Request to verify: triggered by tapping a notification. When `reply` is set, opens Quick reply for this request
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

/** The terminal is there, and its page shows what it asks now, or that it asks nothing. */
const OPENS: ReadonlySet<keyof typeof messages> = new Set([
  "handled",
  "superseded",
  "unverifiable",
]);

/** Opens the terminal, or shows why there is none. Call `cancel` when leaving or navigating elsewhere. */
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
    openInboxFromPush(rpc, verifying.target, signal)
      .then(
        (result) => {
          if (signal.aborted) return;
          const { target } = verifying;
          if (result.status === "current") navigate(result.reference);
          else if ("request" in target && OPENS.has(result.status))
            navigate(target.request.reference);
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
