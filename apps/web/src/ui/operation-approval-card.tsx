import {
  operationApprovalStatus,
  type OperationApproval,
  type OperationApprovalDecision,
} from "@sigo/terminals/contract";
import { useState } from "react";

const actions = [
  { decision: "decline", label: "Decline" },
  { decision: "approve", label: "Approve" },
] as const;

export function OperationApprovalCard({
  approval,
  onDecision,
}: {
  approval: OperationApproval;
  onDecision?: ((decision: OperationApprovalDecision) => Promise<OperationApproval>) | undefined;
}) {
  const [submitted, setSubmitted] = useState<OperationApproval>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = approval.state === "pending" ? (submitted ?? approval) : approval;
  async function decide(decision: OperationApprovalDecision) {
    if (!onDecision || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      setSubmitted(await onDecision(decision));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const { state, agent, origin, target, action } = current;
  return (
    <section
      aria-label="Operation approval"
      aria-busy={busy || state === "executing"}
      data-slot="operation-approval-card"
      className="flex min-w-0 flex-col gap-2 rounded-row bg-surface-card px-3.5 pt-3 pb-3.5 text-fg ring-1 ring-line-hair ring-inset"
    >
      <p role="status" className="m-0 px-1 text-label font-medium text-fg-muted">
        {operationApprovalStatus(current)}
      </p>
      <p className="m-0 px-1 text-label leading-4.5 font-medium wrap-anywhere">{action}</p>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 px-1 text-label text-fg-muted">
        <dt>Agent</dt>
        <dd className="m-0 wrap-anywhere">{agent}</dd>
        <dt>From</dt>
        <dd className="m-0 wrap-anywhere">{origin}</dd>
        <dt>Target</dt>
        <dd className="m-0 wrap-anywhere">{target}</dd>
      </dl>
      {state === "pending" && (
        <div role="group" aria-label="Approval decision" className="flex justify-end gap-2">
          {actions.map(({ decision, label }) => (
            <button
              key={decision}
              type="button"
              disabled={!onDecision || busy}
              onClick={() => void decide(decision)}
              className="h-8 cursor-pointer rounded-capsule border-0 bg-fill-regular px-3.5 text-label text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-muted"
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {state === "unavailable" && (
        <p className="m-0 px-1 text-label text-fg-muted">
          Ask the agent to submit another Request.
        </p>
      )}
      {failed && (state === "pending" || state === "expired" || state === "unavailable") && (
        <p role="alert" className="m-0 px-1 text-label text-fg-muted">
          Could not confirm the decision. Check the Request before trying again.
        </p>
      )}
    </section>
  );
}
