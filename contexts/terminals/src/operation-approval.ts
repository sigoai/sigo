import { z } from "zod";

import { terminalReferenceSchema } from "./reference.ts";

export type OperationApprovalState =
  | "pending"
  | "executing"
  | "approved"
  | "declined"
  | "expired"
  | "unavailable"
  | "outcome_unknown";

export interface OperationApproval {
  id: string;
  origin: string;
  agent: string;
  terminal: z.infer<typeof terminalReferenceSchema>;
  action: string;
  target: string;
  createdAt: number;
  expiresAt: number;
  state: OperationApprovalState;
  decidedBy?: string | undefined;
}

export const operationApprovalIdSchema: z.ZodUUID = z.uuid();

export const operationApprovalSchema: z.ZodType<OperationApproval> = z.strictObject({
  id: operationApprovalIdSchema,
  origin: z.string().min(1).max(160),
  agent: z.string().min(1).max(160),
  terminal: terminalReferenceSchema,
  action: z.string().min(1).max(160),
  target: z.string().min(1).max(160),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  state: z.enum([
    "pending",
    "executing",
    "approved",
    "declined",
    "expired",
    "unavailable",
    "outcome_unknown",
  ]),
  decidedBy: z.string().min(1).max(160).optional(),
});

export type OperationApprovalDecision = "approve" | "decline";

export const operationApprovalDecisionSchema: z.ZodObject<{
  requestId: typeof operationApprovalIdSchema;
  decision: z.ZodEnum<{ approve: "approve"; decline: "decline" }>;
}> = z.strictObject({
  requestId: operationApprovalIdSchema,
  decision: z.enum(["approve", "decline"]),
});
