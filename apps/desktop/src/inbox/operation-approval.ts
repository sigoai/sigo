import type { OperationApprovalSliceVm } from "sigo-native";

const STATES = [
  "pending",
  "executing",
  "approved",
  "declined",
  "expired",
  "unavailable",
  "outcome_unknown",
] as const;

export type OperationApprovalState = (typeof STATES)[number];
export type OperationApprovalDecision = "approve" | "decline";

/** An operation an agent asks approval for, as every card shows it. */
export interface OperationApprovalVm {
  readonly id: string;
  /** The Computer that asked: a decision goes to it and to no other. */
  readonly environmentId: string;
  readonly action: string;
  readonly agent: string;
  readonly fromComputer: string;
  readonly targetComputer: string;
  readonly state: OperationApprovalState;
  readonly decidedBy: string | null;
}

/** Shown when nobody knows whether a decision arrived. It is never sent again by itself. */
export const DECISION_NOT_CONFIRMED =
  "Could not confirm the decision. Check the Request before trying again.";
export const ASK_FOR_ANOTHER_REQUEST = "Ask the agent to submit another Request.";

export function isPending(approval: OperationApprovalSliceVm): boolean {
  return approval.state === "pending";
}

/** Whether a state that the Host reported says what became of the request. */
export function isDecided(state: string): boolean {
  return ["executing", "approved", "declined", "expired", "unavailable"].includes(state);
}

export function mapOperationApprovalSlice(slice: OperationApprovalSliceVm): OperationApprovalVm {
  return {
    id: slice.id,
    environmentId: slice.environmentId,
    action: slice.action,
    agent: slice.agent || "Coding agent",
    fromComputer: slice.computerName || slice.origin,
    targetComputer: slice.target || "Target unavailable",
    // A state this version does not know takes no decision.
    state: STATES.find((state) => state === slice.state) ?? "unavailable",
    decidedBy: slice.decidedBy ?? null,
  };
}

/** The state in words, the same on every client. */
export function operationApprovalStatus({
  state,
  decidedBy,
}: Pick<OperationApprovalVm, "state" | "decidedBy">): string {
  const by = decidedBy ? ` on ${decidedBy}` : "";
  switch (state) {
    case "pending":
      return "Approval required";
    case "executing":
      return "Approved. Applying operation.";
    case "approved":
      return `Approved${by}`;
    case "declined":
      return `Declined${by}`;
    case "expired":
      return "Expired";
    case "unavailable":
      return "Unavailable";
    case "outcome_unknown":
      return "Could not confirm the outcome";
  }
}
