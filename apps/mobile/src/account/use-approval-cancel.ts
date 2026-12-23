import { useState } from "react";

import { cancelApproval } from "../environment-api.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";

export interface ApprovalCancel {
  readonly cancelling: boolean;
  /** The request ended on this phone; `unconfirmed` when the computer could not be told. */
  readonly outcome: "cancelled" | "unconfirmed" | undefined;
  readonly cancel: () => Promise<void>;
  readonly askAgain: () => void;
}

/**
 * Cancels this phone's approval request. The connection stops asking either way, so the outcome stays on screen
 * until the user asks again or a request with another code appears.
 */
export function useApprovalCancel(
  connection: EnvironmentConnection,
  code: string | undefined,
  /** The computer let this phone in, or answered in a way that says more than the cancelled request. */
  answered: boolean,
  retry: () => void,
): ApprovalCancel {
  const [cancelling, setCancelling] = useState(false);
  const [ended, setEnded] = useState<{
    readonly code: string;
    readonly outcome: "cancelled" | "unconfirmed";
  }>();

  if (ended && answered) setEnded(undefined);

  async function cancel() {
    if (cancelling || code === undefined) return;
    setCancelling(true);
    try {
      await cancelApproval(connection, AbortSignal.timeout(10_000), code);
      setEnded({ code, outcome: "cancelled" });
    } catch {
      setEnded({ code, outcome: "unconfirmed" });
    } finally {
      setCancelling(false);
    }
  }

  return {
    cancelling,
    outcome: ended && (code === undefined || code === ended.code) ? ended.outcome : undefined,
    cancel,
    askAgain: () => {
      setEnded(undefined);
      connection.enableEnrollment?.();
      retry();
    },
  };
}
