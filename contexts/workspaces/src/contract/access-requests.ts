import { z } from "zod";

import {
  ACCESS_REQUEST_MESSAGE_MAX_LENGTH,
  accountIdSchema,
  workspaceIdSchema,
  workspaceInviteRoleSchema,
} from "./foundation.ts";
import { invitationTokenSchema } from "./invitations.ts";

// Access requests: a non-member's request to join from a link to something in the Workspace, its
// non-disclosing status, and the Owner-or-inviter decision.

/**
 * Resource reference used to request access to a Workspace without knowing or disclosing the Workspace or item name
 * (ADR-0052, SIGO-589). Supports direct Workspace/Task/Document/Design links as well as expired/revoked invitation or
 * disabled/expired Invite link tokens.
 */
export const accessRequestTargetSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ kind: z.ZodLiteral<"workspace">; workspaceId: z.ZodString }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"task">;
      workspaceId: z.ZodString;
      resourceId: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"document">;
      workspaceId: z.ZodString;
      resourceId: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"design">;
      workspaceId: z.ZodString;
      resourceId: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{ kind: z.ZodLiteral<"invitation">; token: z.ZodString }>,
    z.ZodObject<{ kind: z.ZodLiteral<"inviteLink">; token: z.ZodString }>,
  ]
> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("workspace"), workspaceId: workspaceIdSchema }),
  z.object({
    kind: z.literal("task"),
    workspaceId: workspaceIdSchema,
    resourceId: workspaceIdSchema.optional(),
  }),
  z.object({
    kind: z.literal("document"),
    workspaceId: workspaceIdSchema,
    resourceId: workspaceIdSchema.optional(),
  }),
  z.object({
    kind: z.literal("design"),
    workspaceId: workspaceIdSchema,
    resourceId: workspaceIdSchema.optional(),
  }),
  z.object({ kind: z.literal("invitation"), token: invitationTokenSchema }),
  z.object({ kind: z.literal("inviteLink"), token: invitationTokenSchema }),
]);
export type AccessRequestTarget = z.infer<typeof accessRequestTargetSchema>;

export const createAccessRequestInputSchema: z.ZodObject<{
  target: typeof accessRequestTargetSchema;
  message: z.ZodOptional<z.ZodString>;
}> = z.object({
  target: accessRequestTargetSchema,
  message: z.string().trim().max(ACCESS_REQUEST_MESSAGE_MAX_LENGTH).optional(),
});
export type CreateAccessRequestInput = z.infer<typeof createAccessRequestInputSchema>;

/** Intentionally omits Workspace name, key, color, and item name so leaked links reveal nothing (ADR-0052). */
export const createAccessRequestOutputSchema: z.ZodObject<{
  id: z.ZodString;
  status: z.ZodLiteral<"pending">;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  status: z.literal("pending"),
  createdAt: z.number().int(),
});
export type CreateAccessRequestOutput = z.infer<typeof createAccessRequestOutputSchema>;

export const accessRequestStatusInputSchema: z.ZodObject<{
  target: typeof accessRequestTargetSchema;
}> = z.object({
  target: accessRequestTargetSchema,
});
export type AccessRequestStatusInput = z.infer<typeof accessRequestStatusInputSchema>;

/** Non-disclosing status of the caller's own Access request for a linked resource. */
export const accessRequestStatusOutputSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ status: z.ZodLiteral<"none"> }>,
    z.ZodObject<{
      status: z.ZodLiteral<"pending">;
      id: z.ZodString;
      createdAt: z.ZodNumber;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"alreadyMember">;
      workspaceId: z.ZodString;
    }>,
  ]
> = z.discriminatedUnion("status", [
  z.object({ status: z.literal("none") }),
  z.object({ status: z.literal("pending"), id: workspaceIdSchema, createdAt: z.number().int() }),
  z.object({ status: z.literal("alreadyMember"), workspaceId: workspaceIdSchema }),
]);
export type AccessRequestStatusOutput = z.infer<typeof accessRequestStatusOutputSchema>;

export const withdrawAccessRequestInputSchema: z.ZodObject<{ requestId: z.ZodString }> = z.object({
  requestId: workspaceIdSchema,
});
export type WithdrawAccessRequestInput = z.infer<typeof withdrawAccessRequestInputSchema>;

export const withdrawAccessRequestOutputSchema: z.ZodObject<{ withdrawn: z.ZodLiteral<true> }> =
  z.object({
    withdrawn: z.literal(true),
  });
export type WithdrawAccessRequestOutput = z.infer<typeof withdrawAccessRequestOutputSchema>;

export const listAccessRequestsInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});

/** One pending Access request shown in the Share popover and Workspace settings > Members > Pending. */
export const workspaceAccessRequestSchema: z.ZodObject<{
  id: z.ZodString;
  workspaceId: z.ZodString;
  accountId: z.ZodString;
  requesterName: z.ZodString;
  requesterEmail: z.ZodString;
  message: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  workspaceId: workspaceIdSchema,
  accountId: accountIdSchema,
  requesterName: z.string(),
  requesterEmail: z.string(),
  message: z.string().nullable(),
  createdAt: z.number().int(),
});
export type WorkspaceAccessRequest = z.infer<typeof workspaceAccessRequestSchema>;

export const workspaceAccessRequestListSchema: z.ZodArray<typeof workspaceAccessRequestSchema> =
  z.array(workspaceAccessRequestSchema);

export const approveAccessRequestInputSchema: z.ZodObject<{
  id: z.ZodString;
  requestId: z.ZodString;
  role: z.ZodOptional<typeof workspaceInviteRoleSchema>;
}> = z.object({
  id: workspaceIdSchema,
  requestId: workspaceIdSchema,
  role: workspaceInviteRoleSchema.optional(),
});
export type ApproveAccessRequestInput = z.infer<typeof approveAccessRequestInputSchema>;

export const approveAccessRequestOutputSchema: z.ZodObject<{
  id: z.ZodString;
  status: z.ZodLiteral<"approved">;
  role: typeof workspaceInviteRoleSchema;
  alreadyDecided: z.ZodBoolean;
}> = z.object({
  id: workspaceIdSchema,
  status: z.literal("approved"),
  role: workspaceInviteRoleSchema,
  alreadyDecided: z.boolean(),
});
export type ApproveAccessRequestOutput = z.infer<typeof approveAccessRequestOutputSchema>;

export const declineAccessRequestInputSchema: z.ZodObject<{
  id: z.ZodString;
  requestId: z.ZodString;
}> = z.object({
  id: workspaceIdSchema,
  requestId: workspaceIdSchema,
});
export type DeclineAccessRequestInput = z.infer<typeof declineAccessRequestInputSchema>;

export const declineAccessRequestOutputSchema: z.ZodObject<{
  id: z.ZodString;
  status: z.ZodLiteral<"declined">;
}> = z.object({
  id: workspaceIdSchema,
  status: z.literal("declined"),
});
export type DeclineAccessRequestOutput = z.infer<typeof declineAccessRequestOutputSchema>;
