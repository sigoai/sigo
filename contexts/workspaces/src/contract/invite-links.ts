import { z } from "zod";

import {
  INVITE_LINK_EXPIRY_OPTIONS,
  workspaceIdSchema,
  workspaceInviteRoleSchema,
} from "./foundation.ts";
import {
  acceptInvitationOutputSchema,
  invitationPreviewWorkspaceSchema,
  invitationTokenSchema,
} from "./invitations.ts";

// A Workspace's reusable Invite link: Owner controls, its secret-token preview, and joining.

export const inviteLinkExpirySchema: z.ZodEnum<{
  never: "never";
  "1d": "1d";
  "7d": "7d";
  "30d": "30d";
}> = z.enum(INVITE_LINK_EXPIRY_OPTIONS);
export type InviteLinkExpiry = z.infer<typeof inviteLinkExpirySchema>;

/** Computes the epoch-ms expiry for an Invite link option from `now`, or null for `never`. */
export function inviteLinkExpiresAt(expires: InviteLinkExpiry, now: number): number | null {
  switch (expires) {
    case "never":
      return null;
    case "1d":
      return now + 24 * 60 * 60 * 1000;
    case "7d":
      return now + 7 * 24 * 60 * 60 * 1000;
    case "30d":
      return now + 30 * 24 * 60 * 60 * 1000;
  }
}

export const getWorkspaceInviteLinkInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});
export type GetWorkspaceInviteLinkInput = z.infer<typeof getWorkspaceInviteLinkInputSchema>;

export const setWorkspaceInviteLinkInputSchema: z.ZodObject<{
  id: z.ZodString;
  enabled: z.ZodBoolean;
  role: z.ZodOptional<typeof workspaceInviteRoleSchema>;
  expires: z.ZodOptional<typeof inviteLinkExpirySchema>;
}> = z.object({
  id: workspaceIdSchema,
  enabled: z.boolean(),
  role: workspaceInviteRoleSchema.optional(),
  expires: inviteLinkExpirySchema.optional(),
});
export type SetWorkspaceInviteLinkInput = z.infer<typeof setWorkspaceInviteLinkInputSchema>;

export const resetWorkspaceInviteLinkInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});
export type ResetWorkspaceInviteLinkInput = z.infer<typeof resetWorkspaceInviteLinkInputSchema>;

/**
 * Owner's view of a Workspace's reusable Invite link (ADR-0052, SIGO-588). `token` and `url` are returned only when the
 * link is newly turned on or reset because D1 stores only the SHA-256 `token_hash`.
 */
export const workspaceInviteLinkSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ enabled: z.ZodLiteral<false> }>,
    z.ZodObject<{
      enabled: z.ZodLiteral<true>;
      role: typeof workspaceInviteRoleSchema;
      expires: typeof inviteLinkExpirySchema;
      expiresAt: z.ZodNullable<z.ZodNumber>;
      createdAt: z.ZodNumber;
      updatedAt: z.ZodNumber;
      token: z.ZodOptional<z.ZodString>;
      url: z.ZodOptional<z.ZodString>;
    }>,
  ]
> = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    role: workspaceInviteRoleSchema,
    expires: inviteLinkExpirySchema,
    expiresAt: z.number().int().nullable(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
    token: invitationTokenSchema.optional(),
    url: z.string().optional(),
  }),
]);
export type WorkspaceInviteLink = z.infer<typeof workspaceInviteLinkSchema>;

export const previewInviteLinkInputSchema: z.ZodObject<{ token: z.ZodString }> = z.object({
  token: invitationTokenSchema,
});
export type PreviewInviteLinkInput = z.infer<typeof previewInviteLinkInputSchema>;

export const inviteLinkPreviewViewerSchema: z.ZodObject<{
  email: z.ZodString;
  name: z.ZodString;
  alreadyMember: z.ZodBoolean;
  canJoin: z.ZodBoolean;
  joinedWorkspaceName: z.ZodOptional<z.ZodString>;
}> = z.object({
  email: z.string(),
  name: z.string(),
  alreadyMember: z.boolean(),
  canJoin: z.boolean(),
  joinedWorkspaceName: z.string().optional(),
});

/**
 * Public Invite link preview by secret token (ADR-0052, board WebWorkspaceJoin `source=link`).
 * Disabled, expired, or rotated tokens return `linkOff` without disclosing the Workspace name or members.
 */
export const previewInviteLinkOutputSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      status: z.ZodLiteral<"active">;
      workspace: typeof invitationPreviewWorkspaceSchema;
      role: typeof workspaceInviteRoleSchema;
      members: z.ZodArray<z.ZodObject<{ name: z.ZodString }>>;
      expiresAt: z.ZodNullable<z.ZodNumber>;
      viewer: z.ZodOptional<typeof inviteLinkPreviewViewerSchema>;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"alreadyMember">;
      workspace: typeof invitationPreviewWorkspaceSchema;
      viewer: z.ZodObject<{ email: z.ZodString; name: z.ZodString }>;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"linkOff">;
      viewer: z.ZodOptional<z.ZodObject<{ email: z.ZodString; name: z.ZodString }>>;
    }>,
  ]
> = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("active"),
    workspace: invitationPreviewWorkspaceSchema,
    role: workspaceInviteRoleSchema,
    members: z.array(z.object({ name: z.string() })),
    expiresAt: z.number().int().nullable(),
    viewer: inviteLinkPreviewViewerSchema.optional(),
  }),
  z.object({
    status: z.literal("alreadyMember"),
    workspace: invitationPreviewWorkspaceSchema,
    viewer: z.object({ email: z.string(), name: z.string() }),
  }),
  z.object({
    status: z.literal("linkOff"),
    viewer: z.object({ email: z.string(), name: z.string() }).optional(),
  }),
]);
export type PreviewInviteLinkOutput = z.infer<typeof previewInviteLinkOutputSchema>;

export const joinInviteLinkInputSchema: z.ZodObject<{ token: z.ZodString }> = z.object({
  token: invitationTokenSchema,
});
export type JoinInviteLinkInput = z.infer<typeof joinInviteLinkInputSchema>;

export const joinInviteLinkOutputSchema: typeof acceptInvitationOutputSchema =
  acceptInvitationOutputSchema;
export type JoinInviteLinkOutput = z.infer<typeof joinInviteLinkOutputSchema>;
