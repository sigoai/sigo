import { SigoInbox } from "sigo-native";

import { toast } from "../ui/index.ts";
import {
  DECISION_NOT_CONFIRMED,
  isDecided,
  type OperationApprovalDecision,
} from "./operation-approval.ts";

/**
 * Sends a decision to the Computer that asked. It is never sent again by itself: when the outcome
 * is not known, the person is told to look first.
 */
export async function decideApproval(
  approval: { readonly environmentId: string; readonly id: string },
  decision: OperationApprovalDecision,
): Promise<void> {
  const state = await SigoInbox.decideOperationApproval(
    approval.environmentId,
    approval.id,
    decision,
  ).catch(() => "");
  if (!isDecided(state)) toast({ title: DECISION_NOT_CONFIRMED, tone: "danger" });
}
