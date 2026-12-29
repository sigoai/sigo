import type { OperationApproval } from "@sigo/terminals/contract";
import { useState } from "react";

import { OperationApprovalCard } from "../../ui/operation-approval-card.tsx";
import { useAccountInbox } from "./account-inbox.ts";

/** An operation that waits for approval on one computer, then how it ended. */
export function OperationRequest({
  approval,
  gone,
  held,
}: {
  approval: OperationApproval;
  gone: boolean;
  /** The computer cannot take an answer now. */
  held: boolean;
}) {
  const { decide } = useAccountInbox();
  const [decided, setDecided] = useState<OperationApproval>();
  const latest = approval.state === "pending" ? (decided ?? approval) : approval;
  return (
    <li>
      <OperationApprovalCard
        approval={
          gone && latest.state === "pending" ? { ...latest, state: "unavailable" as const } : latest
        }
        onDecision={
          held
            ? undefined
            : async (decision) => {
                const result = await decide(approval, decision);
                setDecided(result);
                return result;
              }
        }
      />
    </li>
  );
}
