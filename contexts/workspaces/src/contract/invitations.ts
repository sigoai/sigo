import { z } from "zod";

import { workspaceColorSchema } from "../domain/workspace-color.ts";
import { workspaceIdSchema, workspaceInviteRoleSchema } from "./foundation.ts";
import { workspaceSchema } from "./workspace.ts";

// Workspace invitations: single-use, email-addressed offers, their public preview before sign-in, and
// the accept and decline results.

/** One pending (non-expired) Workspace email invitation as shown in Workspace settings > Members > Pending. */
export const workspaceInvitationSchema: z.ZodObject<{
  id: z.ZodString;
  workspaceId: z.ZodString;
  email: z.ZodString;
  role: typeof workspaceInviteRoleSchema;
  invitedBy: z.ZodObject<{ accountId: z.ZodString; name: z.ZodString }>;
  createdAt: z.ZodNumber;
  expiresAt: z.ZodNumber;
  canRevoke: z.ZodBoolean;
  needsUpgrade: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  id: workspaceIdSchema,
  workspaceId: workspaceIdSchema,
  email: z.string(),
  role: workspaceInviteRoleSchema,
  invitedBy: z.object({ accountId: z.string(), name: z.string() }),
  createdAt: z.number().int(),
  expiresAt: z.number().int(),
  canRevoke: z.boolean(),
  needsUpgrade: z.boolean().optional(),
});
export type WorkspaceInvitation = z.infer<typeof workspaceInvitationSchema>;

export const workspaceInvitationListSchema: z.ZodArray<typeof workspaceInvitationSchema> =
  z.array(workspaceInvitationSchema);

export const createInvitationsInputSchema: z.ZodObject<{
  id: z.ZodString;
  emails: z.ZodArray<z.ZodString>;
  role: typeof workspaceInviteRoleSchema;
}> = z.object({
  id: workspaceIdSchema,
  emails: z.array(z.string().trim().min(1).max(320)).min(1).max(50),
  role: workspaceInviteRoleSchema,
});
export type CreateInvitationsInput = z.infer<typeof createInvitationsInputSchema>;

export const invitationCreateStatusSchema: z.ZodEnum<{
  sent: "sent";
  alreadyMember: "alreadyMember";
  invalidEmail: "invalidEmail";
  rateLimited: "rateLimited";
  failed: "failed";
}> = z.enum(["sent", "alreadyMember", "invalidEmail", "rateLimited", "failed"]);
export type InvitationCreateStatus = z.infer<typeof invitationCreateStatusSchema>;

export const invitationCreateItemSchema: z.ZodObject<{
  email: z.ZodString;
  status: typeof invitationCreateStatusSchema;
  invitation: z.ZodOptional<typeof workspaceInvitationSchema>;
  resent: z.ZodOptional<z.ZodBoolean>;
  needsUpgrade: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  email: z.string(),
  status: invitationCreateStatusSchema,
  invitation: workspaceInvitationSchema.optional(),
  resent: z.boolean().optional(),
  needsUpgrade: z.boolean().optional(),
});
export type InvitationCreateItem = z.infer<typeof invitationCreateItemSchema>;

export const createInvitationsOutputSchema: z.ZodObject<{
  results: z.ZodArray<typeof invitationCreateItemSchema>;
}> = z.object({
  results: z.array(invitationCreateItemSchema),
});
export type CreateInvitationsOutput = z.infer<typeof createInvitationsOutputSchema>;

export const checkInvitationsInputSchema: z.ZodObject<{
  id: z.ZodString;
  emails: z.ZodArray<z.ZodString>;
  role: typeof workspaceInviteRoleSchema;
}> = z.object({
  id: workspaceIdSchema,
  emails: z.array(z.string().trim().min(1).max(320)).min(1).max(50),
  role: workspaceInviteRoleSchema,
});
export type CheckInvitationsInput = z.infer<typeof checkInvitationsInputSchema>;

export const checkInvitationsItemSchema: z.ZodObject<{
  email: z.ZodString;
  needsUpgrade: z.ZodBoolean;
}> = z.object({
  email: z.string(),
  needsUpgrade: z.boolean(),
});
export type CheckInvitationsItem = z.infer<typeof checkInvitationsItemSchema>;

export const checkInvitationsOutputSchema: z.ZodObject<{
  results: z.ZodArray<typeof checkInvitationsItemSchema>;
}> = z.object({
  results: z.array(checkInvitationsItemSchema),
});
export type CheckInvitationsOutput = z.infer<typeof checkInvitationsOutputSchema>;

export const listInvitationsInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});

export const invitationActionInputSchema: z.ZodObject<{
  id: z.ZodString;
  invitationId: z.ZodString;
}> = z.object({
  id: workspaceIdSchema,
  invitationId: workspaceIdSchema,
});
export type InvitationActionInput = z.infer<typeof invitationActionInputSchema>;

export const revokeInvitationOutputSchema: z.ZodObject<{
  id: z.ZodString;
  email: z.ZodString;
  role: typeof workspaceInviteRoleSchema;
}> = z.object({
  id: workspaceIdSchema,
  email: z.string(),
  role: workspaceInviteRoleSchema,
});
export type RevokeInvitationOutput = z.infer<typeof revokeInvitationOutputSchema>;

export const invitationTokenSchema: z.ZodString = z.string().min(1).max(256);

export const previewInvitationInputSchema: z.ZodObject<{
  token: z.ZodOptional<z.ZodString>;
  invitationId: z.ZodOptional<z.ZodString>;
}> = z
  .object({
    token: invitationTokenSchema.optional(),
    invitationId: workspaceIdSchema.optional(),
  })
  .refine(({ token, invitationId }) => token !== undefined || invitationId !== undefined, {
    message: "Either token or invitationId is required",
  });
export type PreviewInvitationInput = z.infer<typeof previewInvitationInputSchema>;

export const invitationPreviewWorkspaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  color: typeof workspaceColorSchema;
  memberCount: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  color: workspaceColorSchema,
  memberCount: z.number().int(),
});

export const invitationPreviewViewerSchema: z.ZodObject<{
  email: z.ZodString;
  name: z.ZodString;
  alreadyMember: z.ZodBoolean;
  emailMatches: z.ZodBoolean;
  canJoin: z.ZodBoolean;
  joinedWorkspaceName: z.ZodOptional<z.ZodString>;
}> = z.object({
  email: z.string(),
  name: z.string(),
  alreadyMember: z.boolean(),
  emailMatches: z.boolean(),
  canJoin: z.boolean(),
  joinedWorkspaceName: z.string().optional(),
});

/**
 * Public invitation preview by secret token (ADR-0052, board WebWorkspaceJoin). Dead-token states (`expired`, `revoked`)
 * intentionally omit Workspace name and member list; `expired` carries only the inviter's name so the person knows whom to ask.
 */
export const previewInvitationOutputSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      status: z.ZodLiteral<"pending">;
      invitationId: z.ZodString;
      workspace: typeof invitationPreviewWorkspaceSchema;
      role: typeof workspaceInviteRoleSchema;
      invitedEmail: z.ZodString;
      inviterName: z.ZodString;
      members: z.ZodArray<z.ZodObject<{ name: z.ZodString }>>;
      expiresAt: z.ZodNumber;
      viewer: z.ZodOptional<typeof invitationPreviewViewerSchema>;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"alreadyMember">;
      workspace: typeof invitationPreviewWorkspaceSchema;
      viewer: z.ZodObject<{ email: z.ZodString; name: z.ZodString }>;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"expired">;
      inviterName: z.ZodString;
      viewer: z.ZodOptional<z.ZodObject<{ email: z.ZodString; name: z.ZodString }>>;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"revoked">;
      viewer: z.ZodOptional<z.ZodObject<{ email: z.ZodString; name: z.ZodString }>>;
    }>,
  ]
> = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("pending"),
    invitationId: workspaceIdSchema,
    workspace: invitationPreviewWorkspaceSchema,
    role: workspaceInviteRoleSchema,
    invitedEmail: z.string(),
    inviterName: z.string(),
    members: z.array(z.object({ name: z.string() })),
    expiresAt: z.number().int(),
    viewer: invitationPreviewViewerSchema.optional(),
  }),
  z.object({
    status: z.literal("alreadyMember"),
    workspace: invitationPreviewWorkspaceSchema,
    viewer: z.object({ email: z.string(), name: z.string() }),
  }),
  z.object({
    status: z.literal("expired"),
    inviterName: z.string(),
    viewer: z.object({ email: z.string(), name: z.string() }).optional(),
  }),
  z.object({
    status: z.literal("revoked"),
    viewer: z.object({ email: z.string(), name: z.string() }).optional(),
  }),
]);
export type PreviewInvitationOutput = z.infer<typeof previewInvitationOutputSchema>;

/** Accepts or declines an invitation either by secret email token (any signed-in Account) or by id (verified email match). */
export const respondInvitationInputSchema: z.ZodObject<{
  token: z.ZodOptional<z.ZodString>;
  invitationId: z.ZodOptional<z.ZodString>;
}> = z
  .object({
    token: invitationTokenSchema.optional(),
    invitationId: workspaceIdSchema.optional(),
  })
  .refine(({ token, invitationId }) => token !== undefined || invitationId !== undefined, {
    message: "Either token or invitationId is required",
  });
export type RespondInvitationInput = z.infer<typeof respondInvitationInputSchema>;

export const acceptInvitationOutputSchema: z.ZodObject<{
  workspace: typeof workspaceSchema;
  alreadyMember: z.ZodBoolean;
}> = z.object({
  workspace: workspaceSchema,
  alreadyMember: z.boolean(),
});
export type AcceptInvitationOutput = z.infer<typeof acceptInvitationOutputSchema>;

export const declineInvitationOutputSchema: z.ZodObject<{
  declined: z.ZodLiteral<true>;
}> = z.object({
  declined: z.literal(true),
});
export type DeclineInvitationOutput = z.infer<typeof declineInvitationOutputSchema>;
