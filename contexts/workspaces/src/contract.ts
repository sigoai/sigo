import {
  oc,
  type ContractProcedure,
  type ErrorMapItem,
  type Meta,
  type Schema,
} from "@orpc/contract";
import { z } from "zod";

import { workspaceColorSchema } from "./domain/workspace-color.ts";

export {
  WORKSPACE_COLORS,
  workspaceColorSchema,
  type WorkspaceColor,
} from "./domain/workspace-color.ts";

// Workspace API contract (ADR-0044, ADR-0045): Zod wire schemas, typed errors, REST routes, and pure helpers.
// Routes are relative to the `/v1` prefix the API Worker mounts; React-free and safe for client import.

/** API version base path the contract routes are relative to (`/v1` + `/workspaces/...`); not the Workspace path itself. */
export const WORKSPACES_API_BASE_PATH = "/v1";
/** Path every Workspace route starts with (after the prefix). */
export const WORKSPACES_PATH = "/v1/workspaces";

/** Live (not deleted) Workspaces one Owner may have at once. */
export const MAX_WORKSPACES_PER_OWNER = 100;
/** Days a deleted Workspace can be restored before the purge removes it. */
export const WORKSPACE_RESTORE_DAYS = 7;
/** The restore window in milliseconds. */
export const WORKSPACE_RESTORE_WINDOW_MS: number = WORKSPACE_RESTORE_DAYS * 24 * 60 * 60 * 1000;
/** Days a Workspace invitation stays valid before expiring (derived from `expires_at`, ADR-0052). */
export const INVITATION_TTL_DAYS = 7;
/** Invitation lifetime in milliseconds. */
export const INVITATION_TTL_MS: number = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;
/** Operational abuse cap: maximum active people (Owner, Members, and Guests combined) in one Workspace (ADR-0052). */
export const MAX_MEMBERS_PER_WORKSPACE = 200;
/** Operational abuse cap: maximum invitations one Account may send in a rolling 24-hour window (ADR-0052). */
export const MAX_INVITATIONS_PER_ACCOUNT_PER_DAY = 50;
/** Rolling window for the per-Account daily invitation cap in milliseconds. */
export const INVITATION_DAY_WINDOW_MS: number = 24 * 60 * 60 * 1000;
/** Prefix distinguishing reusable Invite link tokens from single-use email invitation tokens on `/join/<token>`. */
export const INVITE_LINK_TOKEN_PREFIX = "lnk_";
/** Preset lifetimes for a Workspace's reusable Invite link (ADR-0052, decision 0105). */
export const INVITE_LINK_EXPIRY_OPTIONS = ["never", "1d", "7d", "30d"] as const;
/** True when `token` carries the Invite link prefix (`lnk_`). */
export function isInviteLinkToken(token: string): boolean {
  return token.startsWith(INVITE_LINK_TOKEN_PREFIX);
}
/** Cooldown between Access requests from the same Account to the same Workspace (ADR-0052: 24 hours). */
export const ACCESS_REQUEST_COOLDOWN_MS: number = 24 * 60 * 60 * 1000;
/** Maximum length of the optional note attached to an Access request. */
export const ACCESS_REQUEST_MESSAGE_MAX_LENGTH = 500;

/** Workspace name: 1-64 characters after trimming surrounding whitespace. */
export const workspaceNameSchema: z.ZodString = z.string().trim().min(1).max(64);
/** Workspace key: 2-5 uppercase ASCII letters, shown as the Task number prefix. */
export const workspaceKeySchema: z.ZodString = z.string().regex(/^[A-Z]{2,5}$/);
export const workspaceRoleSchema: z.ZodEnum<{ owner: "owner"; member: "member"; guest: "guest" }> =
  z.enum(["owner", "member", "guest"]);
/** Roles that can be assigned when inviting or admitting someone to a Workspace (never Owner). */
export const workspaceInviteRoleSchema: z.ZodEnum<{ member: "member"; guest: "guest" }> = z.enum([
  "member",
  "guest",
]);
/** How a person joined a Workspace (ADR-0052): created it, or via an invitation, the Invite link, an Access request, or a transfer. */
export const workspaceMemberViaSchema: z.ZodEnum<{
  created: "created";
  invitation: "invitation";
  link: "link";
  request: "request";
  transfer: "transfer";
}> = z.enum(["created", "invitation", "link", "request", "transfer"]);
export const workspaceIdSchema: z.ZodString = z.string().min(1).max(64);
export const accountIdSchema: z.ZodString = z.string().min(1).max(128);
/** Non-owner Workspace roles that the Owner can assign via `members.setRole` (ADR-0052). */
export const assignableWorkspaceRoleSchema: z.ZodEnum<{ member: "member"; guest: "guest" }> =
  z.enum(["member", "guest"]);
/** Account plan tiers recognized by Workspace entitlement checks (ADR-0052). */
export const workspacePlanTierSchema: z.ZodEnum<{ free: "free"; pro: "pro"; max: "max" }> = z.enum([
  "free",
  "pro",
  "max",
]);

export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;
export type WorkspaceInviteRole = z.infer<typeof workspaceInviteRoleSchema>;
export type AssignableWorkspaceRole = z.infer<typeof assignableWorkspaceRoleSchema>;
export type WorkspaceMemberVia = z.infer<typeof workspaceMemberViaSchema>;
export type WorkspacePlanTier = z.infer<typeof workspacePlanTierSchema>;

/**
 * Workspace as seen by the requesting Account; timestamps are epoch milliseconds. `canInvite` is true when this Account may
 * invite people: always for the Owner, for Members while `Members can invite` is on, never for Guests.
 */
export const workspaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  key: z.ZodString;
  color: typeof workspaceColorSchema;
  version: z.ZodNumber;
  role: typeof workspaceRoleSchema;
  memberCount: z.ZodNumber;
  membersCanInvite: z.ZodBoolean;
  canInvite: z.ZodBoolean;
  createdAt: z.ZodNumber;
  updatedAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  key: z.string(),
  color: workspaceColorSchema,
  version: z.number().int(),
  role: workspaceRoleSchema,
  memberCount: z.number().int(),
  membersCanInvite: z.boolean(),
  canInvite: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const createWorkspaceInputSchema: z.ZodObject<{
  name: z.ZodString;
  key: z.ZodString;
  color: typeof workspaceColorSchema;
}> = z.object({ name: workspaceNameSchema, key: workspaceKeySchema, color: workspaceColorSchema });
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceInputSchema>;

export const getWorkspaceInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});

/**
 * Partial update of a Workspace's editable fields, guarded by the version the client last saw (ADR-0045). Omitted fields
 * keep their value; an update that names none of `name`, `key`, `color`, and `membersCanInvite` is rejected as invalid input.
 */
export const updateWorkspaceInputSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodOptional<z.ZodString>;
  key: z.ZodOptional<z.ZodString>;
  color: z.ZodOptional<typeof workspaceColorSchema>;
  membersCanInvite: z.ZodOptional<z.ZodBoolean>;
  version: z.ZodNumber;
}> = z
  .object({
    id: workspaceIdSchema,
    name: workspaceNameSchema.optional(),
    key: workspaceKeySchema.optional(),
    color: workspaceColorSchema.optional(),
    membersCanInvite: z.boolean().optional(),
    version: z.number().int().min(1),
  })
  .refine(
    ({ name, key, color, membersCanInvite }) =>
      name !== undefined ||
      key !== undefined ||
      color !== undefined ||
      membersCanInvite !== undefined,
    { message: "An update must change name, key, color, or membersCanInvite" },
  );
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceInputSchema>;

export const workspaceListSchema: z.ZodArray<typeof workspaceSchema> = z.array(workspaceSchema);

/** Deletes a Workspace at the version the client last saw; sent as the JSON body of `DELETE /workspaces/{id}`. */
export const deleteWorkspaceInputSchema: z.ZodObject<{ id: z.ZodString; version: z.ZodNumber }> =
  z.object({ id: workspaceIdSchema, version: z.number().int().min(1) });
export type DeleteWorkspaceInput = z.infer<typeof deleteWorkspaceInputSchema>;

export const restoreWorkspaceInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});

/**
 * A Workspace its Owner deleted and can still restore; `restoreUntil` is `deletedAt` plus the restore window, after which
 * the purge removes it. Only the Owner ever sees this shape.
 */
export const deletedWorkspaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  key: z.ZodString;
  color: typeof workspaceColorSchema;
  memberCount: z.ZodNumber;
  deletedAt: z.ZodNumber;
  restoreUntil: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  key: z.string(),
  color: workspaceColorSchema,
  memberCount: z.number().int(),
  deletedAt: z.number().int(),
  restoreUntil: z.number().int(),
});
export type DeletedWorkspace = z.infer<typeof deletedWorkspaceSchema>;

export const deletedWorkspaceListSchema: z.ZodArray<typeof deletedWorkspaceSchema> =
  z.array(deletedWorkspaceSchema);

/** Epoch milliseconds until which a Workspace deleted at `deletedAt` can be restored. */
export function workspaceRestoreUntil(deletedAt: number): number {
  return deletedAt + WORKSPACE_RESTORE_WINDOW_MS;
}

export const listWorkspaceMembersInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});

/**
 * One active member of a Workspace as the requester sees it. `email` is present only for the Owner's view (ADR-0052,
 * decision 0105); `you` marks the requester's own row.
 */
export const workspaceMemberSchema: z.ZodObject<{
  accountId: z.ZodString;
  name: z.ZodString;
  email: z.ZodOptional<z.ZodString>;
  role: typeof workspaceRoleSchema;
  via: typeof workspaceMemberViaSchema;
  joinedAt: z.ZodNumber;
  you: z.ZodBoolean;
  needsUpgradeForMember: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  accountId: z.string(),
  name: z.string(),
  email: z.string().optional(),
  role: workspaceRoleSchema,
  via: workspaceMemberViaSchema,
  joinedAt: z.number().int(),
  you: z.boolean(),
  needsUpgradeForMember: z.boolean().optional(),
});
export type WorkspaceMember = z.infer<typeof workspaceMemberSchema>;

/** Members of a Workspace: the Owner first, then everyone else by join time. */
export const workspaceMemberListSchema: z.ZodArray<typeof workspaceMemberSchema> =
  z.array(workspaceMemberSchema);

/** One Account that shares a live Workspace with the requester, suggested while typing in the Share popover (decision 0105). */
export const workspaceCollaboratorSchema: z.ZodObject<{
  accountId: z.ZodString;
  name: z.ZodString;
  email: z.ZodString;
}> = z.object({
  accountId: accountIdSchema,
  name: z.string(),
  email: z.string(),
});
export type WorkspaceCollaborator = z.infer<typeof workspaceCollaboratorSchema>;

export const workspaceCollaboratorListSchema: z.ZodArray<typeof workspaceCollaboratorSchema> =
  z.array(workspaceCollaboratorSchema);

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
      kind: z.ZodLiteral<"page">;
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
    kind: z.literal("page"),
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

export const setWorkspaceMemberRoleInputSchema: z.ZodObject<{
  id: z.ZodString;
  accountId: z.ZodString;
  role: typeof assignableWorkspaceRoleSchema;
}> = z.object({
  id: workspaceIdSchema,
  accountId: accountIdSchema,
  role: assignableWorkspaceRoleSchema,
});
export type SetWorkspaceMemberRoleInput = z.infer<typeof setWorkspaceMemberRoleInputSchema>;

export const removeWorkspaceMemberInputSchema: z.ZodObject<{
  id: z.ZodString;
  accountId: z.ZodString;
  reassignTasksTo: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: workspaceIdSchema,
  accountId: accountIdSchema,
  reassignTasksTo: accountIdSchema.optional(),
});
export type RemoveWorkspaceMemberInput = z.infer<typeof removeWorkspaceMemberInputSchema>;

export const removeWorkspaceMemberOutputSchema: z.ZodObject<{ removed: z.ZodBoolean }> = z.object({
  removed: z.boolean(),
});
export type RemoveWorkspaceMemberOutput = z.infer<typeof removeWorkspaceMemberOutputSchema>;

export const leaveWorkspaceInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});
export type LeaveWorkspaceInput = z.infer<typeof leaveWorkspaceInputSchema>;

export const leaveWorkspaceOutputSchema: z.ZodObject<{ left: z.ZodBoolean }> = z.object({
  left: z.boolean(),
});
export type LeaveWorkspaceOutput = z.infer<typeof leaveWorkspaceOutputSchema>;

export const listWorkspaceMemberEventsInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});

export const workspaceMemberEventKindSchema: z.ZodEnum<{
  invited: "invited";
  joined: "joined";
  left: "left";
  removed: "removed";
  role_changed: "role_changed";
  transferred: "transferred";
}> = z.enum(["invited", "joined", "left", "removed", "role_changed", "transferred"]);
export type WorkspaceMemberEventKind = z.infer<typeof workspaceMemberEventKindSchema>;

/** One membership history event shown to the Workspace Owner (ADR-0052, last 20 events, newest first). */
export const workspaceMemberEventSchema: z.ZodObject<{
  id: z.ZodString;
  kind: typeof workspaceMemberEventKindSchema;
  actorAccountId: z.ZodNullable<z.ZodString>;
  actorName: z.ZodNullable<z.ZodString>;
  subjectAccountId: z.ZodNullable<z.ZodString>;
  subjectName: z.ZodNullable<z.ZodString>;
  subjectEmail: z.ZodNullable<z.ZodString>;
  role: z.ZodNullable<typeof workspaceRoleSchema>;
  via: z.ZodNullable<typeof workspaceMemberViaSchema>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string(),
  kind: workspaceMemberEventKindSchema,
  actorAccountId: z.string().nullable(),
  actorName: z.string().nullable(),
  subjectAccountId: z.string().nullable(),
  subjectName: z.string().nullable(),
  subjectEmail: z.string().nullable(),
  role: workspaceRoleSchema.nullable(),
  via: workspaceMemberViaSchema.nullable(),
  createdAt: z.number().int(),
});
export type WorkspaceMemberEvent = z.infer<typeof workspaceMemberEventSchema>;

export const workspaceMemberEventListSchema: z.ZodArray<typeof workspaceMemberEventSchema> =
  z.array(workspaceMemberEventSchema);

export const workspaceMemberImpactInputSchema: z.ZodObject<{
  id: z.ZodString;
  accountId: z.ZodString;
}> = z.object({
  id: workspaceIdSchema,
  accountId: accountIdSchema,
});
export type WorkspaceMemberImpactInput = z.infer<typeof workspaceMemberImpactInputSchema>;

/** Counts of consequences that apply if a member is removed, leaves, or is demoted to Guest. */
export const workspaceMemberImpactSchema: z.ZodObject<{
  openTasks: z.ZodNumber;
  bots: z.ZodNumber;
  inProgressAttempts: z.ZodNumber;
  reviewRequests: z.ZodNumber;
  pendingInvitations: z.ZodNumber;
}> = z.object({
  openTasks: z.number().int().min(0),
  bots: z.number().int().min(0),
  inProgressAttempts: z.number().int().min(0),
  reviewRequests: z.number().int().min(0),
  pendingInvitations: z.number().int().min(0),
});
export type WorkspaceMemberImpact = z.infer<typeof workspaceMemberImpactSchema>;

/** Minimal Workspace identity carried by account-level Inbox items and informational notifications. */
export const workspaceInboxWorkspaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  color: typeof workspaceColorSchema;
}> = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  color: workspaceColorSchema,
});
export type WorkspaceInboxWorkspace = z.infer<typeof workspaceInboxWorkspaceSchema>;

/**
 * Pending email invitation surfaced in the invitee's Inbox `Needs you` group when their verified email matches
 * (ADR-0052, SIGO-586). Derived live from `workspace_invitations`; resolves on every device once accepted or declined.
 */
export const workspaceInboxInvitationItemSchema: z.ZodObject<{
  kind: z.ZodLiteral<"invitation">;
  id: z.ZodString;
  workspace: typeof workspaceInboxWorkspaceSchema;
  inviterName: z.ZodString;
  role: typeof workspaceInviteRoleSchema;
  canJoin: z.ZodBoolean;
  createdAt: z.ZodNumber;
  expiresAt: z.ZodNumber;
}> = z.object({
  kind: z.literal("invitation"),
  id: workspaceIdSchema,
  workspace: workspaceInboxWorkspaceSchema,
  inviterName: z.string(),
  role: workspaceInviteRoleSchema,
  canJoin: z.boolean(),
  createdAt: z.number().int(),
  expiresAt: z.number().int(),
});
export type WorkspaceInboxInvitationItem = z.infer<typeof workspaceInboxInvitationItemSchema>;

/**
 * Pending non-member Access request surfaced in Inbox `Needs you` for every member who can invite
 * (Owner always; Member while `Members can invite` is on; never Guests). Derived live from `workspace_access_requests`.
 */
export const workspaceInboxAccessRequestItemSchema: z.ZodObject<{
  kind: z.ZodLiteral<"access_request">;
  id: z.ZodString;
  workspace: typeof workspaceInboxWorkspaceSchema;
  requester: z.ZodObject<{
    accountId: z.ZodString;
    name: z.ZodString;
    email: z.ZodString;
  }>;
  message: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  kind: z.literal("access_request"),
  id: workspaceIdSchema,
  workspace: workspaceInboxWorkspaceSchema,
  requester: z.object({
    accountId: accountIdSchema,
    name: z.string(),
    email: z.string(),
  }),
  message: z.string().nullable(),
  createdAt: z.number().int(),
});
export type WorkspaceInboxAccessRequestItem = z.infer<typeof workspaceInboxAccessRequestItemSchema>;

/**
 * Pending ownership transfer surfaced in the designated Member's Inbox `Needs you` group (ADR-0046, ADR-0052).
 * Derived live from `workspace_ownership_transfers`; resolves across every device once accepted, declined, or canceled.
 */
export const workspaceInboxOwnershipTransferItemSchema: z.ZodObject<{
  kind: z.ZodLiteral<"ownership_transfer">;
  id: z.ZodString;
  workspace: typeof workspaceInboxWorkspaceSchema;
  fromName: z.ZodString;
  canOwn: z.ZodBoolean;
  ownedWorkspaceCount: z.ZodNumber;
  createdAt: z.ZodNumber;
}> = z.object({
  kind: z.literal("ownership_transfer"),
  id: workspaceIdSchema,
  workspace: workspaceInboxWorkspaceSchema,
  fromName: z.string(),
  canOwn: z.boolean(),
  ownedWorkspaceCount: z.number().int().min(0),
  createdAt: z.number().int(),
});
export type WorkspaceInboxOwnershipTransferItem = z.infer<
  typeof workspaceInboxOwnershipTransferItemSchema
>;

/** Actionable Workspace items in the account-level Inbox `Needs you` group (ADR-0052). */
export const workspaceInboxItemSchema: z.ZodDiscriminatedUnion<
  [
    typeof workspaceInboxInvitationItemSchema,
    typeof workspaceInboxAccessRequestItemSchema,
    typeof workspaceInboxOwnershipTransferItemSchema,
  ]
> = z.discriminatedUnion("kind", [
  workspaceInboxInvitationItemSchema,
  workspaceInboxAccessRequestItemSchema,
  workspaceInboxOwnershipTransferItemSchema,
]);
export type WorkspaceInboxItem = z.infer<typeof workspaceInboxItemSchema>;

export const invitationAcceptedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"invitation_accepted">;
  workspace: typeof workspaceInboxWorkspaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  kind: z.literal("invitation_accepted"),
  workspace: workspaceInboxWorkspaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type InvitationAcceptedNotification = z.infer<typeof invitationAcceptedNotificationSchema>;

export const removedFromWorkspaceNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"removed_from_workspace">;
  workspace: typeof workspaceInboxWorkspaceSchema;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  kind: z.literal("removed_from_workspace"),
  workspace: workspaceInboxWorkspaceSchema,
  createdAt: z.number().int(),
});
export type RemovedFromWorkspaceNotification = z.infer<
  typeof removedFromWorkspaceNotificationSchema
>;

export const accessRequestApprovedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"access_request_approved">;
  workspace: typeof workspaceInboxWorkspaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  kind: z.literal("access_request_approved"),
  workspace: workspaceInboxWorkspaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type AccessRequestApprovedNotification = z.infer<
  typeof accessRequestApprovedNotificationSchema
>;

export const accessRequestDeclinedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"access_request_declined">;
  workspace: typeof workspaceInboxWorkspaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  kind: z.literal("access_request_declined"),
  workspace: workspaceInboxWorkspaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type AccessRequestDeclinedNotification = z.infer<
  typeof accessRequestDeclinedNotificationSchema
>;

export const transferAcceptedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"transfer_accepted">;
  workspace: typeof workspaceInboxWorkspaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  kind: z.literal("transfer_accepted"),
  workspace: workspaceInboxWorkspaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type TransferAcceptedNotification = z.infer<typeof transferAcceptedNotificationSchema>;

export const transferDeclinedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"transfer_declined">;
  workspace: typeof workspaceInboxWorkspaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  kind: z.literal("transfer_declined"),
  workspace: workspaceInboxWorkspaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type TransferDeclinedNotification = z.infer<typeof transferDeclinedNotificationSchema>;

/** Unread account-level informational notifications shown in Inbox `Done` and cleared when read (ADR-0052). */
export const accountNotificationSchema: z.ZodDiscriminatedUnion<
  [
    typeof invitationAcceptedNotificationSchema,
    typeof removedFromWorkspaceNotificationSchema,
    typeof accessRequestApprovedNotificationSchema,
    typeof accessRequestDeclinedNotificationSchema,
    typeof transferAcceptedNotificationSchema,
    typeof transferDeclinedNotificationSchema,
  ]
> = z.discriminatedUnion("kind", [
  invitationAcceptedNotificationSchema,
  removedFromWorkspaceNotificationSchema,
  accessRequestApprovedNotificationSchema,
  accessRequestDeclinedNotificationSchema,
  transferAcceptedNotificationSchema,
  transferDeclinedNotificationSchema,
]);
export type AccountNotification = z.infer<typeof accountNotificationSchema>;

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

export const workspaceInboxOutputSchema: z.ZodObject<{
  items: z.ZodArray<typeof workspaceInboxItemSchema>;
  notifications: z.ZodArray<typeof accountNotificationSchema>;
}> = z.object({
  items: z.array(workspaceInboxItemSchema),
  notifications: z.array(accountNotificationSchema),
});
export type WorkspaceInboxOutput = z.infer<typeof workspaceInboxOutputSchema>;

export const markNotificationReadInputSchema: z.ZodObject<{ notificationId: z.ZodString }> =
  z.object({
    notificationId: workspaceIdSchema,
  });
export type MarkNotificationReadInput = z.infer<typeof markNotificationReadInputSchema>;

export const markNotificationReadOutputSchema: z.ZodObject<{
  id: z.ZodString;
  readAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  readAt: z.number().int(),
});
export type MarkNotificationReadOutput = z.infer<typeof markNotificationReadOutputSchema>;

/**
 * Typed Workspace errors. `NOT_FOUND` covers non-members, deleted Workspaces, and unknown ids alike so existence is never disclosed.
 * `VERSION_CONFLICT` carries the latest Workspace as `data` so the client can show it instead of overwriting it.
 * `RESTORE_EXPIRED` answers a restore after the restore window, until the purge removes the Workspace (then `NOT_FOUND`).
 * `GUEST_READ_ONLY` answers any write a Guest attempts: Guests view, comment, and review, but never change a Workspace.
 */
export const WORKSPACE_ERROR_CODES = {
  notFound: "NOT_FOUND",
  keyTaken: "WORKSPACE_KEY_TAKEN",
  limitReached: "WORKSPACE_LIMIT_REACHED",
  memberLimitReached: "WORKSPACE_MEMBER_LIMIT_REACHED",
  joinLimitReached: "JOIN_LIMIT_REACHED",
  entitlementRequired: "ENTITLEMENT_REQUIRED",
  ownerOnly: "OWNER_ONLY",
  guestReadOnly: "GUEST_READ_ONLY",
  versionConflict: "VERSION_CONFLICT",
  restoreExpired: "RESTORE_EXPIRED",
  invitationExpired: "INVITATION_EXPIRED",
  invitationRevoked: "INVITATION_REVOKED",
  invitationAlreadyAccepted: "INVITATION_ALREADY_ACCEPTED",
  invitationRateLimited: "INVITATION_RATE_LIMITED",
  invitationDeliveryFailed: "INVITATION_DELIVERY_FAILED",
  inviteLinkInvalid: "INVITE_LINK_INVALID",
  ownerCannotLeave: "OWNER_CANNOT_LEAVE",
  ownerRoleImmutable: "OWNER_ROLE_IMMUTABLE",
  invalidReassignTarget: "INVALID_REASSIGN_TARGET",
  alreadyMember: "ALREADY_MEMBER",
  accessRequestRateLimited: "ACCESS_REQUEST_RATE_LIMITED",
  accessRequestAlreadyPending: "ACCESS_REQUEST_ALREADY_PENDING",
  accessRequestAlreadyDecided: "ACCESS_REQUEST_ALREADY_DECIDED",
  invalidTransferTarget: "INVALID_TRANSFER_TARGET",
  transferAlreadyPending: "TRANSFER_ALREADY_PENDING",
  transferNotPending: "TRANSFER_NOT_PENDING",
} as const;

export type WorkspaceErrorMap = {
  NOT_FOUND: ErrorMapItem<Schema<unknown, unknown>>;
  WORKSPACE_KEY_TAKEN: ErrorMapItem<Schema<unknown, unknown>>;
  WORKSPACE_LIMIT_REACHED: ErrorMapItem<Schema<unknown, unknown>>;
  WORKSPACE_MEMBER_LIMIT_REACHED: ErrorMapItem<Schema<unknown, unknown>>;
  JOIN_LIMIT_REACHED: ErrorMapItem<Schema<unknown, unknown>>;
  ENTITLEMENT_REQUIRED: ErrorMapItem<Schema<unknown, unknown>>;
  OWNER_ONLY: ErrorMapItem<Schema<unknown, unknown>>;
  GUEST_READ_ONLY: ErrorMapItem<Schema<unknown, unknown>>;
  VERSION_CONFLICT: ErrorMapItem<typeof workspaceSchema>;
  RESTORE_EXPIRED: ErrorMapItem<Schema<unknown, unknown>>;
  INVITATION_EXPIRED: ErrorMapItem<Schema<unknown, unknown>>;
  INVITATION_REVOKED: ErrorMapItem<Schema<unknown, unknown>>;
  INVITATION_ALREADY_ACCEPTED: ErrorMapItem<Schema<unknown, unknown>>;
  INVITATION_RATE_LIMITED: ErrorMapItem<Schema<unknown, unknown>>;
  INVITATION_DELIVERY_FAILED: ErrorMapItem<Schema<unknown, unknown>>;
  INVITE_LINK_INVALID: ErrorMapItem<Schema<unknown, unknown>>;
  OWNER_CANNOT_LEAVE: ErrorMapItem<Schema<unknown, unknown>>;
  OWNER_ROLE_IMMUTABLE: ErrorMapItem<Schema<unknown, unknown>>;
  INVALID_REASSIGN_TARGET: ErrorMapItem<Schema<unknown, unknown>>;
  ALREADY_MEMBER: ErrorMapItem<Schema<unknown, unknown>>;
  ACCESS_REQUEST_RATE_LIMITED: ErrorMapItem<Schema<unknown, unknown>>;
  ACCESS_REQUEST_ALREADY_PENDING: ErrorMapItem<Schema<unknown, unknown>>;
  ACCESS_REQUEST_ALREADY_DECIDED: ErrorMapItem<Schema<unknown, unknown>>;
  INVALID_TRANSFER_TARGET: ErrorMapItem<Schema<unknown, unknown>>;
  TRANSFER_ALREADY_PENDING: ErrorMapItem<Schema<unknown, unknown>>;
  TRANSFER_NOT_PENDING: ErrorMapItem<Schema<unknown, unknown>>;
};

const workspaceErrors: WorkspaceErrorMap = {
  NOT_FOUND: { status: 404, message: "Workspace not found" },
  WORKSPACE_KEY_TAKEN: {
    status: 409,
    message: "Workspace key is already used by another of your Workspaces",
  },
  WORKSPACE_LIMIT_REACHED: { status: 409, message: "Workspace limit reached" },
  WORKSPACE_MEMBER_LIMIT_REACHED: {
    status: 409,
    message: "This Workspace has reached its member limit",
  },
  JOIN_LIMIT_REACHED: {
    status: 409,
    message: "You have reached your plan limit for joining Workspaces as a Member",
  },
  ENTITLEMENT_REQUIRED: { status: 402, message: "A Workspace entitlement is required" },
  OWNER_ONLY: { status: 403, message: "Only the Workspace Owner can do this" },
  GUEST_READ_ONLY: { status: 403, message: "Guests can view, comment, and review, but can't edit" },
  VERSION_CONFLICT: {
    status: 409,
    message: "The Workspace changed since you last loaded it",
    data: workspaceSchema,
  },
  RESTORE_EXPIRED: { status: 410, message: "The restore window for this Workspace has ended" },
  INVITATION_EXPIRED: { status: 410, message: "This invitation expired" },
  INVITATION_REVOKED: { status: 410, message: "This invitation is no longer valid" },
  INVITATION_ALREADY_ACCEPTED: { status: 410, message: "This invitation has already been used" },
  INVITATION_RATE_LIMITED: {
    status: 429,
    message: "You have reached the daily invitation limit",
  },
  INVITATION_DELIVERY_FAILED: {
    status: 502,
    message: "Could not deliver the invitation email",
  },
  INVITE_LINK_INVALID: {
    status: 410,
    message: "This invite link no longer works",
  },
  OWNER_CANNOT_LEAVE: {
    status: 409,
    message:
      "The Workspace Owner can't leave or be removed. Transfer ownership or delete the Workspace instead",
  },
  OWNER_ROLE_IMMUTABLE: {
    status: 409,
    message: "The Workspace Owner's role can only change through ownership transfer",
  },
  INVALID_REASSIGN_TARGET: {
    status: 400,
    message: "Open Tasks can only be reassigned to an active member who can edit",
  },
  ALREADY_MEMBER: {
    status: 409,
    message: "You are already a member of this Workspace",
  },
  ACCESS_REQUEST_RATE_LIMITED: {
    status: 429,
    message: "You can only request access to this Workspace once every 24 hours",
  },
  ACCESS_REQUEST_ALREADY_PENDING: {
    status: 409,
    message: "You already have a pending access request for this Workspace",
  },
  ACCESS_REQUEST_ALREADY_DECIDED: {
    status: 409,
    message: "This access request has already been handled",
  },
  INVALID_TRANSFER_TARGET: {
    status: 400,
    message: "Ownership can only be transferred to an active Member",
  },
  TRANSFER_ALREADY_PENDING: {
    status: 409,
    message: "This Workspace already has a pending ownership transfer",
  },
  TRANSFER_NOT_PENDING: {
    status: 409,
    message: "This ownership transfer is no longer pending",
  },
};

export type WorkspacesContract = {
  create: ContractProcedure<
    typeof createWorkspaceInputSchema,
    typeof workspaceSchema,
    WorkspaceErrorMap,
    Meta
  >;
  list: ContractProcedure<
    Schema<unknown, unknown>,
    typeof workspaceListSchema,
    WorkspaceErrorMap,
    Meta
  >;
  get: ContractProcedure<
    typeof getWorkspaceInputSchema,
    typeof workspaceSchema,
    WorkspaceErrorMap,
    Meta
  >;
  update: ContractProcedure<
    typeof updateWorkspaceInputSchema,
    typeof workspaceSchema,
    WorkspaceErrorMap,
    Meta
  >;
  delete: ContractProcedure<
    typeof deleteWorkspaceInputSchema,
    typeof deletedWorkspaceSchema,
    WorkspaceErrorMap,
    Meta
  >;
  listDeleted: ContractProcedure<
    Schema<unknown, unknown>,
    typeof deletedWorkspaceListSchema,
    WorkspaceErrorMap,
    Meta
  >;
  collaborators: ContractProcedure<
    Schema<unknown, unknown>,
    typeof workspaceCollaboratorListSchema,
    WorkspaceErrorMap,
    Meta
  >;
  restore: ContractProcedure<
    typeof restoreWorkspaceInputSchema,
    typeof workspaceSchema,
    WorkspaceErrorMap,
    Meta
  >;
  leave: ContractProcedure<
    typeof leaveWorkspaceInputSchema,
    typeof leaveWorkspaceOutputSchema,
    WorkspaceErrorMap,
    Meta
  >;
  members: {
    list: ContractProcedure<
      typeof listWorkspaceMembersInputSchema,
      typeof workspaceMemberListSchema,
      WorkspaceErrorMap,
      Meta
    >;
    events: ContractProcedure<
      typeof listWorkspaceMemberEventsInputSchema,
      typeof workspaceMemberEventListSchema,
      WorkspaceErrorMap,
      Meta
    >;
    impact: ContractProcedure<
      typeof workspaceMemberImpactInputSchema,
      typeof workspaceMemberImpactSchema,
      WorkspaceErrorMap,
      Meta
    >;
    setRole: ContractProcedure<
      typeof setWorkspaceMemberRoleInputSchema,
      typeof workspaceMemberSchema,
      WorkspaceErrorMap,
      Meta
    >;
    remove: ContractProcedure<
      typeof removeWorkspaceMemberInputSchema,
      typeof removeWorkspaceMemberOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
  };
  invitations: {
    create: ContractProcedure<
      typeof createInvitationsInputSchema,
      typeof createInvitationsOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    check: ContractProcedure<
      typeof checkInvitationsInputSchema,
      typeof checkInvitationsOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    list: ContractProcedure<
      typeof listInvitationsInputSchema,
      typeof workspaceInvitationListSchema,
      WorkspaceErrorMap,
      Meta
    >;
    revoke: ContractProcedure<
      typeof invitationActionInputSchema,
      typeof revokeInvitationOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    resend: ContractProcedure<
      typeof invitationActionInputSchema,
      typeof workspaceInvitationSchema,
      WorkspaceErrorMap,
      Meta
    >;
    preview: ContractProcedure<
      typeof previewInvitationInputSchema,
      typeof previewInvitationOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    accept: ContractProcedure<
      typeof respondInvitationInputSchema,
      typeof acceptInvitationOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    decline: ContractProcedure<
      typeof respondInvitationInputSchema,
      typeof declineInvitationOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
  };
  inviteLink: {
    get: ContractProcedure<
      typeof getWorkspaceInviteLinkInputSchema,
      typeof workspaceInviteLinkSchema,
      WorkspaceErrorMap,
      Meta
    >;
    set: ContractProcedure<
      typeof setWorkspaceInviteLinkInputSchema,
      typeof workspaceInviteLinkSchema,
      WorkspaceErrorMap,
      Meta
    >;
    reset: ContractProcedure<
      typeof resetWorkspaceInviteLinkInputSchema,
      typeof workspaceInviteLinkSchema,
      WorkspaceErrorMap,
      Meta
    >;
    preview: ContractProcedure<
      typeof previewInviteLinkInputSchema,
      typeof previewInviteLinkOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    join: ContractProcedure<
      typeof joinInviteLinkInputSchema,
      typeof joinInviteLinkOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
  };
  accessRequests: {
    create: ContractProcedure<
      typeof createAccessRequestInputSchema,
      typeof createAccessRequestOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    status: ContractProcedure<
      typeof accessRequestStatusInputSchema,
      typeof accessRequestStatusOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    withdraw: ContractProcedure<
      typeof withdrawAccessRequestInputSchema,
      typeof withdrawAccessRequestOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    list: ContractProcedure<
      typeof listAccessRequestsInputSchema,
      typeof workspaceAccessRequestListSchema,
      WorkspaceErrorMap,
      Meta
    >;
    approve: ContractProcedure<
      typeof approveAccessRequestInputSchema,
      typeof approveAccessRequestOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    decline: ContractProcedure<
      typeof declineAccessRequestInputSchema,
      typeof declineAccessRequestOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
  };
  inbox: {
    list: ContractProcedure<
      Schema<unknown, unknown>,
      typeof workspaceInboxOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    markNotificationRead: ContractProcedure<
      typeof markNotificationReadInputSchema,
      typeof markNotificationReadOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
  };
  transfer: {
    get: ContractProcedure<
      typeof getWorkspaceTransferInputSchema,
      typeof nullableWorkspaceOwnershipTransferSchema,
      WorkspaceErrorMap,
      Meta
    >;
    create: ContractProcedure<
      typeof createWorkspaceTransferInputSchema,
      typeof workspaceOwnershipTransferSchema,
      WorkspaceErrorMap,
      Meta
    >;
    cancel: ContractProcedure<
      typeof cancelWorkspaceTransferInputSchema,
      typeof cancelWorkspaceTransferOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    accept: ContractProcedure<
      typeof respondWorkspaceTransferInputSchema,
      typeof acceptWorkspaceTransferOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
    decline: ContractProcedure<
      typeof respondWorkspaceTransferInputSchema,
      typeof declineWorkspaceTransferOutputSchema,
      WorkspaceErrorMap,
      Meta
    >;
  };
};

const base = oc.errors(workspaceErrors);

/** The Workspace oRPC contract; the server implements it and clients derive typed calls and React Query options from it. */
export const workspacesContract: WorkspacesContract = {
  create: base
    .route({ method: "POST", path: "/workspaces", successStatus: 201 })
    .input(createWorkspaceInputSchema)
    .output(workspaceSchema),
  list: base.route({ method: "GET", path: "/workspaces" }).output(workspaceListSchema),
  get: base
    .route({ method: "GET", path: "/workspaces/{id}" })
    .input(getWorkspaceInputSchema)
    .output(workspaceSchema),
  update: base
    .route({ method: "PUT", path: "/workspaces/{id}" })
    .input(updateWorkspaceInputSchema)
    .output(workspaceSchema),
  // `version` travels in the JSON body: the oRPC OpenAPI link sends a body for every non-GET method, the server decodes
  // it, and the Desktop IPC proxy forwards it (verified by SIGO-478 tests).
  delete: base
    .route({ method: "DELETE", path: "/workspaces/{id}" })
    .input(deleteWorkspaceInputSchema)
    .output(deletedWorkspaceSchema),
  // Static `/workspaces/deleted` and `/workspaces/collaborators` win over `/workspaces/{id}` in the router (covered by the HTTP tests).
  listDeleted: base
    .route({ method: "GET", path: "/workspaces/deleted" })
    .output(deletedWorkspaceListSchema),
  collaborators: base
    .route({ method: "GET", path: "/workspaces/collaborators" })
    .output(workspaceCollaboratorListSchema),
  restore: base
    .route({ method: "POST", path: "/workspaces/{id}/restore" })
    .input(restoreWorkspaceInputSchema)
    .output(workspaceSchema),
  leave: base
    .route({ method: "POST", path: "/workspaces/{id}/leave" })
    .input(leaveWorkspaceInputSchema)
    .output(leaveWorkspaceOutputSchema),
  members: {
    list: base
      .route({ method: "GET", path: "/workspaces/{id}/members" })
      .input(listWorkspaceMembersInputSchema)
      .output(workspaceMemberListSchema),
    events: base
      .route({ method: "GET", path: "/workspaces/{id}/members/events" })
      .input(listWorkspaceMemberEventsInputSchema)
      .output(workspaceMemberEventListSchema),
    impact: base
      .route({ method: "GET", path: "/workspaces/{id}/members/{accountId}/impact" })
      .input(workspaceMemberImpactInputSchema)
      .output(workspaceMemberImpactSchema),
    setRole: base
      .route({ method: "PUT", path: "/workspaces/{id}/members/{accountId}/role" })
      .input(setWorkspaceMemberRoleInputSchema)
      .output(workspaceMemberSchema),
    remove: base
      .route({ method: "DELETE", path: "/workspaces/{id}/members/{accountId}" })
      .input(removeWorkspaceMemberInputSchema)
      .output(removeWorkspaceMemberOutputSchema),
  },
  invitations: {
    create: base
      .route({ method: "POST", path: "/workspaces/{id}/invitations" })
      .input(createInvitationsInputSchema)
      .output(createInvitationsOutputSchema),
    check: base
      .route({ method: "POST", path: "/workspaces/{id}/invitations/check" })
      .input(checkInvitationsInputSchema)
      .output(checkInvitationsOutputSchema),
    list: base
      .route({ method: "GET", path: "/workspaces/{id}/invitations" })
      .input(listInvitationsInputSchema)
      .output(workspaceInvitationListSchema),
    revoke: base
      .route({ method: "POST", path: "/workspaces/{id}/invitations/{invitationId}/revoke" })
      .input(invitationActionInputSchema)
      .output(revokeInvitationOutputSchema),
    resend: base
      .route({ method: "POST", path: "/workspaces/{id}/invitations/{invitationId}/resend" })
      .input(invitationActionInputSchema)
      .output(workspaceInvitationSchema),
    preview: base
      .route({ method: "POST", path: "/workspaces/invitations/preview" })
      .input(previewInvitationInputSchema)
      .output(previewInvitationOutputSchema),
    accept: base
      .route({ method: "POST", path: "/workspaces/invitations/accept" })
      .input(respondInvitationInputSchema)
      .output(acceptInvitationOutputSchema),
    decline: base
      .route({ method: "POST", path: "/workspaces/invitations/decline" })
      .input(respondInvitationInputSchema)
      .output(declineInvitationOutputSchema),
  },
  inviteLink: {
    get: base
      .route({ method: "GET", path: "/workspaces/{id}/invite-link" })
      .input(getWorkspaceInviteLinkInputSchema)
      .output(workspaceInviteLinkSchema),
    set: base
      .route({ method: "PUT", path: "/workspaces/{id}/invite-link" })
      .input(setWorkspaceInviteLinkInputSchema)
      .output(workspaceInviteLinkSchema),
    reset: base
      .route({ method: "POST", path: "/workspaces/{id}/invite-link/reset" })
      .input(resetWorkspaceInviteLinkInputSchema)
      .output(workspaceInviteLinkSchema),
    preview: base
      .route({ method: "POST", path: "/workspaces/invite-link/preview" })
      .input(previewInviteLinkInputSchema)
      .output(previewInviteLinkOutputSchema),
    join: base
      .route({ method: "POST", path: "/workspaces/invite-link/join" })
      .input(joinInviteLinkInputSchema)
      .output(joinInviteLinkOutputSchema),
  },
  accessRequests: {
    // Static `/workspaces/access-requests` routes win over `/workspaces/{id}` in the oRPC OpenAPI router.
    create: base
      .route({ method: "POST", path: "/workspaces/access-requests", successStatus: 201 })
      .input(createAccessRequestInputSchema)
      .output(createAccessRequestOutputSchema),
    status: base
      .route({ method: "POST", path: "/workspaces/access-requests/status" })
      .input(accessRequestStatusInputSchema)
      .output(accessRequestStatusOutputSchema),
    withdraw: base
      .route({ method: "POST", path: "/workspaces/access-requests/{requestId}/withdraw" })
      .input(withdrawAccessRequestInputSchema)
      .output(withdrawAccessRequestOutputSchema),
    list: base
      .route({ method: "GET", path: "/workspaces/{id}/access-requests" })
      .input(listAccessRequestsInputSchema)
      .output(workspaceAccessRequestListSchema),
    approve: base
      .route({ method: "POST", path: "/workspaces/{id}/access-requests/{requestId}/approve" })
      .input(approveAccessRequestInputSchema)
      .output(approveAccessRequestOutputSchema),
    decline: base
      .route({ method: "POST", path: "/workspaces/{id}/access-requests/{requestId}/decline" })
      .input(declineAccessRequestInputSchema)
      .output(declineAccessRequestOutputSchema),
  },
  inbox: {
    // Static `/workspaces/inbox` wins over `/workspaces/{id}` in the oRPC OpenAPI router.
    list: base
      .route({ method: "GET", path: "/workspaces/inbox" })
      .output(workspaceInboxOutputSchema),
    markNotificationRead: base
      .route({ method: "POST", path: "/workspaces/inbox/notifications/{notificationId}/read" })
      .input(markNotificationReadInputSchema)
      .output(markNotificationReadOutputSchema),
  },
  transfer: {
    get: base
      .route({ method: "GET", path: "/workspaces/{id}/transfer" })
      .input(getWorkspaceTransferInputSchema)
      .output(nullableWorkspaceOwnershipTransferSchema),
    create: base
      .route({ method: "POST", path: "/workspaces/{id}/transfer", successStatus: 201 })
      .input(createWorkspaceTransferInputSchema)
      .output(workspaceOwnershipTransferSchema),
    cancel: base
      .route({ method: "POST", path: "/workspaces/{id}/transfer/cancel" })
      .input(cancelWorkspaceTransferInputSchema)
      .output(cancelWorkspaceTransferOutputSchema),
    accept: base
      .route({ method: "POST", path: "/workspaces/{id}/transfer/accept" })
      .input(respondWorkspaceTransferInputSchema)
      .output(acceptWorkspaceTransferOutputSchema),
    decline: base
      .route({ method: "POST", path: "/workspaces/{id}/transfer/decline" })
      .input(respondWorkspaceTransferInputSchema)
      .output(declineWorkspaceTransferOutputSchema),
  },
};

/** True when `pathname` belongs to the Workspace API (the API Worker mounts the oRPC handler only for these). */
export function isWorkspacesPath(pathname: string): boolean {
  return pathname === WORKSPACES_PATH || pathname.startsWith(`${WORKSPACES_PATH}/`);
}

export {
  suggestWorkspaceKey,
  isValidWorkspaceKey,
  defaultWorkspaceColor,
} from "./domain/workspace-key.ts";
export {
  FORMER_MEMBER_LABEL,
  resolveWorkspaceAuthor,
  type WorkspaceAuthor,
} from "./domain/workspace-author.ts";
export { uuidv7 } from "./domain/uuidv7.ts";
export {
  readWorkspaceSyncRoute,
  WORKSPACE_CHANGE_LOG_RETENTION_MS,
  WORKSPACE_MUTATION_RETENTION_MS,
  WORKSPACE_SYNC_ERROR_CODES,
  WORKSPACE_SYNC_PROTOCOL,
  workspaceChangeOpSchema,
  workspaceChangeRecordSchema,
  workspaceMutateInputSchema,
  workspaceMutateOutputSchema,
  workspacePullOutputSchema,
  workspaceQueryInputSchema,
  workspaceQueryOutputSchema,
  workspaceSnapshotCollectionSchema,
  workspaceSnapshotPhaseSchema,
  workspaceSyncContract,
  workspaceSyncEventSchema,
  workspaceSyncInputSchema,
  workspaceSyncPath,
  workspaceSyncRpcBasePath,
  type WorkspaceChangeOp,
  type WorkspaceChangeRecord,
  type WorkspaceMutateInput,
  type WorkspaceMutateOutput,
  type WorkspacePullOutput,
  type WorkspaceQueryInput,
  type WorkspaceQueryOutput,
  type WorkspaceSnapshotCollection,
  type WorkspaceSnapshotPhase,
  type WorkspaceSyncContract,
  type WorkspaceSyncErrorCode,
  type WorkspaceSyncErrorMap,
  type WorkspaceSyncEvent,
  type WorkspaceSyncInput,
  type WorkspaceSyncRouteMatch,
} from "./sync-contract.ts";

export {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  GET_DOCUMENT_QUERY,
  LIST_DOCUMENTS_QUERY,
  SET_DOCUMENT_PROJECT_MUTATION,
  createDocumentInputSchema,
  createDocumentResultSchema,
  createWorkspaceDocument,
  setDocumentProjectInputSchema,
  workspaceDocumentSchema,
  workspaceDocumentListItemSchema,
  type CreateDocumentInput,
  type SetDocumentProjectInput,
  type WorkspaceDocument,
  type WorkspaceDocumentListItem,
} from "./document-contract.ts";

export {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  PROJECT_STATUS_LABELS,
  UPDATE_PROJECT_MUTATION,
  applyProjectOverlay,
  canRestoreProject,
  canonicalProjectRepositorySchema,
  canonicalWorkspaceProjectSchema,
  createProjectInputSchema,
  deletedProjectMessage,
  createWorkspaceProject,
  matchingWorkspaceProjects,
  projectEventSchema,
  projectLifecycleInputSchema,
  projectRestoreDeadline,
  projectMutationResultSchema,
  projectRepositorySchema,
  projectStatusSchema,
  sortWorkspaceProjects,
  updateProjectInputSchema,
  updateWorkspaceProject,
  workspaceProjectSchema,
  type CreateProjectInput,
  type ProjectEvent,
  type ProjectStatus,
  type UpdateProjectInput,
  type WorkspaceProject,
} from "./project-contract.ts";

export { workspaceBrowserSearch, type WorkspaceBrowserResource } from "./browser-links.ts";

export {
  PROJECTS_RESOLVE_PATH,
  RESOLVE_PROJECT_LINK_QUERY,
  findLinkedProject,
  parseProjectLinkReference,
  projectLinkLookupSchema,
  projectLinkReference,
  resolvedProjectLinkSchema,
  type ResolvedProjectLink,
} from "./project-links.ts";

export {
  calculateProjectProgress,
  projectProgressSchema,
  type ProjectProgress,
} from "./project-progress.ts";

export {
  documentPaletteItems,
  OPEN_DOCUMENT_COMMAND,
  OPEN_PROJECT_COMMAND,
  OPEN_WORKSPACE_COMMAND,
  projectPaletteItems,
  workspacePaletteItems,
  type WorkspacePaletteEntry,
} from "./palette-items.ts";
