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
  explainer?:
    | {
        id: string;
        version: number;
        thumbnail: boolean;
        workspaceName?: string | undefined;
        memberCount?: number | undefined;
      }
    | undefined;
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
  explainer: z
    .object({
      id: z.uuid(),
      version: z.number().int().positive(),
      thumbnail: z.boolean(),
      workspaceName: z.string().min(1).max(160).optional(),
      memberCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export const OPERATION_APPROVAL_PATH = "/api/inbox/approval";

export type OperationApprovalDecision = "approve" | "decline";

export const operationApprovalDecisionSchema: z.ZodObject<{
  requestId: typeof operationApprovalIdSchema;
  decision: z.ZodEnum<{ approve: "approve"; decline: "decline" }>;
}> = z.strictObject({
  requestId: operationApprovalIdSchema,
  decision: z.enum(["approve", "decline"]),
});

export function operationApprovalStatus({ state, decidedBy }: OperationApproval): string {
  switch (state) {
    case "pending":
      return "Approval required";
    case "executing":
      return "Approved. Applying operation.";
    case "approved":
      return decidedBy ? `Approved on ${decidedBy}` : "Approved";
    case "declined":
      return decidedBy ? `Declined on ${decidedBy}` : "Declined";
    case "expired":
      return "Expired";
    case "unavailable":
      return "Unavailable";
    case "outcome_unknown":
      return "Could not confirm the outcome";
  }
}
