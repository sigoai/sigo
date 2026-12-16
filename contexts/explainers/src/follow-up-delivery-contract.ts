import { z } from "zod";

import {
  followUpAnswerSchema,
  followUpChoicesSchema,
  followUpFailureSchema,
  followUpResponderSchema,
  followUpTerminalSchema,
  type FollowUpFailure,
  type FollowUpResponder,
  type SignedFollowUp,
} from "./follow-up-contract.ts";
import { explainerCommitSchema } from "./origin-contract.ts";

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
    | {
        state: "active";
        terminal: { coreId: string; address: string };
        responder?: FollowUpResponder | undefined;
      }
    | {
        state: "answered";
        answer: string;
        responder?: FollowUpResponder | undefined;
        checked?: boolean | undefined;
        checkedCommit?: string | undefined;
      }
    | {
        state: "needs-you";
        question: string;
        choices?: string[] | undefined;
        responder?: FollowUpResponder | undefined;
      }
    | { state: "failed"; failure: FollowUpFailure }
    | { state: "revision"; version: number }
  );
export const followUpOutcomeSchema: z.ZodType<FollowUpOutcome> = z.discriminatedUnion("state", [
  z.strictObject({
    ...claimFields,
    state: z.literal("active"),
    terminal: followUpTerminalSchema,
    responder: followUpResponderSchema.optional(),
  }),
  z.strictObject({
    ...claimFields,
    state: z.literal("answered"),
    answer: followUpAnswerSchema,
    responder: followUpResponderSchema.optional(),
    checked: z.boolean().optional(),
    checkedCommit: explainerCommitSchema.optional(),
  }),
  z.strictObject({
    ...claimFields,
    state: z.literal("needs-you"),
    question: followUpAnswerSchema,
    choices: followUpChoicesSchema.optional(),
    responder: followUpResponderSchema.optional(),
  }),
  z.strictObject({ ...claimFields, state: z.literal("failed"), failure: followUpFailureSchema }),
  z.strictObject({ ...claimFields, state: z.literal("revision"), version: claimFields.revision }),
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
