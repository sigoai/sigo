import { z } from "zod";

import { accountIdSchema, workspaceIdSchema } from "./foundation.ts";
import { workspaceSchema } from "./workspace.ts";

// Ownership transfer: the Owner's offer to make one existing Member the Owner, and its responses
// (ADR-0046, ADR-0052).

/** Active pending ownership transfer for a Workspace as seen by its Owner (ADR-0046, ADR-0052). */
export const workspaceOwnershipTransferSchema: z.ZodObject<{
  id: z.ZodString;
  workspaceId: z.ZodString;
  fromAccountId: z.ZodString;
  fromName: z.ZodString;
  toAccountId: z.ZodString;
  toName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  workspaceId: workspaceIdSchema,
  fromAccountId: accountIdSchema,
  fromName: z.string(),
  toAccountId: accountIdSchema,
  toName: z.string(),
  createdAt: z.number().int(),
});
export type WorkspaceOwnershipTransfer = z.infer<typeof workspaceOwnershipTransferSchema>;

export const nullableWorkspaceOwnershipTransferSchema: z.ZodNullable<
  typeof workspaceOwnershipTransferSchema
> = workspaceOwnershipTransferSchema.nullable();

export const getWorkspaceTransferInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});
export type GetWorkspaceTransferInput = z.infer<typeof getWorkspaceTransferInputSchema>;

export const createWorkspaceTransferInputSchema: z.ZodObject<{
  id: z.ZodString;
  toAccountId: z.ZodString;
}> = z.object({
  id: workspaceIdSchema,
  toAccountId: accountIdSchema,
});
export type CreateWorkspaceTransferInput = z.infer<typeof createWorkspaceTransferInputSchema>;

export const cancelWorkspaceTransferInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});
export type CancelWorkspaceTransferInput = z.infer<typeof cancelWorkspaceTransferInputSchema>;

export const cancelWorkspaceTransferOutputSchema: z.ZodObject<{ canceled: z.ZodBoolean }> =
  z.object({
    canceled: z.boolean(),
  });
export type CancelWorkspaceTransferOutput = z.infer<typeof cancelWorkspaceTransferOutputSchema>;

export const respondWorkspaceTransferInputSchema: z.ZodObject<{
  id: z.ZodString;
  transferId: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: workspaceIdSchema,
  transferId: workspaceIdSchema.optional(),
});
export type RespondWorkspaceTransferInput = z.infer<typeof respondWorkspaceTransferInputSchema>;

export const acceptWorkspaceTransferOutputSchema: z.ZodObject<{
  workspace: typeof workspaceSchema;
}> = z.object({
  workspace: workspaceSchema,
});
export type AcceptWorkspaceTransferOutput = z.infer<typeof acceptWorkspaceTransferOutputSchema>;

export const declineWorkspaceTransferOutputSchema: z.ZodObject<{ declined: z.ZodLiteral<true> }> =
  z.object({
    declined: z.literal(true),
  });
export type DeclineWorkspaceTransferOutput = z.infer<typeof declineWorkspaceTransferOutputSchema>;
