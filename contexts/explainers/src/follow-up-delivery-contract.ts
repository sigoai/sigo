import { z } from "zod";

import {
  followUpAnswerSchema,
  followUpFailureSchema,
  followUpTerminalSchema,
  type SignedFollowUp,
  type FollowUpFailure,
} from "./follow-up-contract.ts";

export interface FollowUpJob {
  intent: SignedFollowUp;
  html: string;
  sourceNote: string;
}

export interface FollowUpClaim {
  id: string;
  followUpId: string;
  revision: number;
  attempt: string;
}
const claimFields = {
  id: z.uuid(),
  followUpId: z.uuid(),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  attempt: z.uuid(),
};
export const followUpClaimSchema: z.ZodType<FollowUpClaim> = z.object(claimFields);

export type FollowUpOutcome = FollowUpClaim &
  (
    | { state: "active"; terminal: { coreId: string; address: string } }
    | { state: "answered"; answer: string }
    | { state: "failed"; failure: FollowUpFailure }
    | { state: "revision"; version: number }
  );
export const followUpOutcomeSchema: z.ZodType<FollowUpOutcome> = z.discriminatedUnion("state", [
  z.object({ ...claimFields, state: z.literal("active"), terminal: followUpTerminalSchema }),
  z.object({ ...claimFields, state: z.literal("answered"), answer: followUpAnswerSchema }),
  z.object({ ...claimFields, state: z.literal("failed"), failure: followUpFailureSchema }),
  z.object({ ...claimFields, state: z.literal("revision"), version: claimFields.revision }),
]);

export interface FollowUpDeliveryScope {
  environmentId: string;
  generation: string;
}
export const followUpDeliveryScopeSchema: z.ZodObject<{
  environmentId: z.ZodString;
  generation: z.ZodString;
}> = z.object({
  environmentId: z.string().min(1).max(128),
  generation: z.string().min(1),
});
