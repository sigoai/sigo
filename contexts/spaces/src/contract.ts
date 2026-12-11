import {
  oc,
  type ContractProcedure,
  type ErrorMapItem,
  type Meta,
  type Schema,
} from "@orpc/contract";
import { z } from "zod";

// Space API contract (ADR-0044, ADR-0045): Zod wire schemas, typed errors, REST routes, and pure helpers.
// Routes are relative to the `/v1` prefix the API Worker mounts; React-free and safe for client import.

/** API version base path the contract routes are relative to (`/v1` + `/spaces/...`); not the Space path itself. */
export const SPACES_API_BASE_PATH = "/v1";
/** Path every Space route starts with (after the prefix). */
export const SPACES_PATH = "/v1/spaces";

/** Live (not deleted) Spaces one Owner may have at once. */
export const MAX_SPACES_PER_OWNER = 100;
/** Days a deleted Space can be restored before the purge removes it. */
export const SPACE_RESTORE_DAYS = 7;
/** The restore window in milliseconds. */
export const SPACE_RESTORE_WINDOW_MS: number = SPACE_RESTORE_DAYS * 24 * 60 * 60 * 1000;
/** Days a Space invitation stays valid before expiring (derived from `expires_at`, ADR-0052). */
export const INVITATION_TTL_DAYS = 7;
/** Invitation lifetime in milliseconds. */
export const INVITATION_TTL_MS: number = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;
/** Operational abuse cap: maximum active people (Owner, Members, and Guests combined) in one Space (ADR-0052). */
export const MAX_MEMBERS_PER_SPACE = 200;
/** Operational abuse cap: maximum invitations one Account may send in a rolling 24-hour window (ADR-0052). */
export const MAX_INVITATIONS_PER_ACCOUNT_PER_DAY = 50;
/** Rolling window for the per-Account daily invitation cap in milliseconds. */
export const INVITATION_DAY_WINDOW_MS: number = 24 * 60 * 60 * 1000;
/** Prefix distinguishing reusable Invite link tokens from single-use email invitation tokens on `/join/<token>`. */
export const INVITE_LINK_TOKEN_PREFIX = "lnk_";
/** Preset lifetimes for a Space's reusable Invite link (ADR-0052, decision 0105). */
export const INVITE_LINK_EXPIRY_OPTIONS = ["never", "1d", "7d", "30d"] as const;
/** True when `token` carries the Invite link prefix (`lnk_`). */
export function isInviteLinkToken(token: string): boolean {
  return token.startsWith(INVITE_LINK_TOKEN_PREFIX);
}
/** Cooldown between Access requests from the same Account to the same Space (ADR-0052: 24 hours). */
export const ACCESS_REQUEST_COOLDOWN_MS: number = 24 * 60 * 60 * 1000;
/** Maximum length of the optional note attached to an Access request. */
export const ACCESS_REQUEST_MESSAGE_MAX_LENGTH = 500;

export const SPACE_COLORS = ["tile-1", "tile-2", "tile-3", "tile-4"] as const;

/** Space name: 1-64 characters after trimming surrounding whitespace. */
export const spaceNameSchema: z.ZodString = z.string().trim().min(1).max(64);
/** Space key: 2-5 uppercase ASCII letters, shown as the Task number prefix. */
export const spaceKeySchema: z.ZodString = z.string().regex(/^[A-Z]{2,5}$/);
/** Space color: one of the four Space tile tones; design tokens map it to real colors. */
export const spaceColorSchema: z.ZodEnum<{
  "tile-1": "tile-1";
  "tile-2": "tile-2";
  "tile-3": "tile-3";
  "tile-4": "tile-4";
}> = z.enum(SPACE_COLORS);
export const spaceRoleSchema: z.ZodEnum<{ owner: "owner"; member: "member"; guest: "guest" }> =
  z.enum(["owner", "member", "guest"]);
/** Roles that can be assigned when inviting or admitting someone to a Space (never Owner). */
export const spaceInviteRoleSchema: z.ZodEnum<{ member: "member"; guest: "guest" }> = z.enum([
  "member",
  "guest",
]);
/** How a person joined a Space (ADR-0052): created it, or via an invitation, the Invite link, an Access request, or a transfer. */
export const spaceMemberViaSchema: z.ZodEnum<{
  created: "created";
  invitation: "invitation";
  link: "link";
  request: "request";
  transfer: "transfer";
}> = z.enum(["created", "invitation", "link", "request", "transfer"]);
export const spaceIdSchema: z.ZodString = z.string().min(1).max(64);
export const accountIdSchema: z.ZodString = z.string().min(1).max(128);
/** Non-owner Space roles that the Owner can assign via `members.setRole` (ADR-0052). */
export const assignableSpaceRoleSchema: z.ZodEnum<{ member: "member"; guest: "guest" }> = z.enum([
  "member",
  "guest",
]);

export type SpaceColor = z.infer<typeof spaceColorSchema>;
export type SpaceRole = z.infer<typeof spaceRoleSchema>;
export type SpaceInviteRole = z.infer<typeof spaceInviteRoleSchema>;
export type AssignableSpaceRole = z.infer<typeof assignableSpaceRoleSchema>;
export type SpaceMemberVia = z.infer<typeof spaceMemberViaSchema>;

/**
 * Space as seen by the requesting Account; timestamps are epoch milliseconds. `canInvite` is true when this Account may
 * invite people: always for the Owner, for Members while `Members can invite` is on, never for Guests.
 */
export const spaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  key: z.ZodString;
  color: typeof spaceColorSchema;
  version: z.ZodNumber;
  role: typeof spaceRoleSchema;
  memberCount: z.ZodNumber;
  membersCanInvite: z.ZodBoolean;
  canInvite: z.ZodBoolean;
  createdAt: z.ZodNumber;
  updatedAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  name: z.string(),
  key: z.string(),
  color: spaceColorSchema,
  version: z.number().int(),
  role: spaceRoleSchema,
  memberCount: z.number().int(),
  membersCanInvite: z.boolean(),
  canInvite: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type Space = z.infer<typeof spaceSchema>;

export const createSpaceInputSchema: z.ZodObject<{
  name: z.ZodString;
  key: z.ZodString;
  color: typeof spaceColorSchema;
}> = z.object({ name: spaceNameSchema, key: spaceKeySchema, color: spaceColorSchema });
export type CreateSpaceInput = z.infer<typeof createSpaceInputSchema>;

export const getSpaceInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});

/**
 * Partial update of a Space's editable fields, guarded by the version the client last saw (ADR-0045). Omitted fields
 * keep their value; an update that names none of `name`, `key`, `color`, and `membersCanInvite` is rejected as invalid input.
 */
export const updateSpaceInputSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodOptional<z.ZodString>;
  key: z.ZodOptional<z.ZodString>;
  color: z.ZodOptional<typeof spaceColorSchema>;
  membersCanInvite: z.ZodOptional<z.ZodBoolean>;
  version: z.ZodNumber;
}> = z
  .object({
    id: spaceIdSchema,
    name: spaceNameSchema.optional(),
    key: spaceKeySchema.optional(),
    color: spaceColorSchema.optional(),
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
export type UpdateSpaceInput = z.infer<typeof updateSpaceInputSchema>;

export const spaceListSchema: z.ZodArray<typeof spaceSchema> = z.array(spaceSchema);

/** Deletes a Space at the version the client last saw; sent as the JSON body of `DELETE /spaces/{id}`. */
export const deleteSpaceInputSchema: z.ZodObject<{ id: z.ZodString; version: z.ZodNumber }> =
  z.object({ id: spaceIdSchema, version: z.number().int().min(1) });
export type DeleteSpaceInput = z.infer<typeof deleteSpaceInputSchema>;

export const restoreSpaceInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});

/**
 * A Space its Owner deleted and can still restore; `restoreUntil` is `deletedAt` plus the restore window, after which
 * the purge removes it. Only the Owner ever sees this shape.
 */
export const deletedSpaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  key: z.ZodString;
  color: typeof spaceColorSchema;
  memberCount: z.ZodNumber;
  deletedAt: z.ZodNumber;
  restoreUntil: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  name: z.string(),
  key: z.string(),
  color: spaceColorSchema,
  memberCount: z.number().int(),
  deletedAt: z.number().int(),
  restoreUntil: z.number().int(),
});
export type DeletedSpace = z.infer<typeof deletedSpaceSchema>;

export const deletedSpaceListSchema: z.ZodArray<typeof deletedSpaceSchema> =
  z.array(deletedSpaceSchema);

/** Epoch milliseconds until which a Space deleted at `deletedAt` can be restored. */
export function spaceRestoreUntil(deletedAt: number): number {
  return deletedAt + SPACE_RESTORE_WINDOW_MS;
}

export const listSpaceMembersInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});

/**
 * One active member of a Space as the requester sees it. `email` is present only for the Owner's view (ADR-0052,
 * decision 0105); `you` marks the requester's own row.
 */
export const spaceMemberSchema: z.ZodObject<{
  accountId: z.ZodString;
  name: z.ZodString;
  email: z.ZodOptional<z.ZodString>;
  role: typeof spaceRoleSchema;
  via: typeof spaceMemberViaSchema;
  joinedAt: z.ZodNumber;
  you: z.ZodBoolean;
  needsUpgradeForMember: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  accountId: z.string(),
  name: z.string(),
  email: z.string().optional(),
  role: spaceRoleSchema,
  via: spaceMemberViaSchema,
  joinedAt: z.number().int(),
  you: z.boolean(),
  needsUpgradeForMember: z.boolean().optional(),
});
export type SpaceMember = z.infer<typeof spaceMemberSchema>;

/** Members of a Space: the Owner first, then everyone else by join time. */
export const spaceMemberListSchema: z.ZodArray<typeof spaceMemberSchema> =
  z.array(spaceMemberSchema);

/** One Account that shares a live Space with the requester, suggested while typing in the Share popover (decision 0105). */
export const spaceCollaboratorSchema: z.ZodObject<{
  accountId: z.ZodString;
  name: z.ZodString;
  email: z.ZodString;
}> = z.object({
  accountId: accountIdSchema,
  name: z.string(),
  email: z.string(),
});
export type SpaceCollaborator = z.infer<typeof spaceCollaboratorSchema>;

export const spaceCollaboratorListSchema: z.ZodArray<typeof spaceCollaboratorSchema> =
  z.array(spaceCollaboratorSchema);

/** One pending (non-expired) Space email invitation as shown in Space settings > Members > Pending. */
export const spaceInvitationSchema: z.ZodObject<{
  id: z.ZodString;
  spaceId: z.ZodString;
  email: z.ZodString;
  role: typeof spaceInviteRoleSchema;
  invitedBy: z.ZodObject<{ accountId: z.ZodString; name: z.ZodString }>;
  createdAt: z.ZodNumber;
  expiresAt: z.ZodNumber;
  canRevoke: z.ZodBoolean;
  needsUpgrade: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  id: spaceIdSchema,
  spaceId: spaceIdSchema,
  email: z.string(),
  role: spaceInviteRoleSchema,
  invitedBy: z.object({ accountId: z.string(), name: z.string() }),
  createdAt: z.number().int(),
  expiresAt: z.number().int(),
  canRevoke: z.boolean(),
  needsUpgrade: z.boolean().optional(),
});
export type SpaceInvitation = z.infer<typeof spaceInvitationSchema>;

export const spaceInvitationListSchema: z.ZodArray<typeof spaceInvitationSchema> =
  z.array(spaceInvitationSchema);

export const createInvitationsInputSchema: z.ZodObject<{
  id: z.ZodString;
  emails: z.ZodArray<z.ZodString>;
  role: typeof spaceInviteRoleSchema;
}> = z.object({
  id: spaceIdSchema,
  emails: z.array(z.string().trim().min(1).max(320)).min(1).max(50),
  role: spaceInviteRoleSchema,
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
  invitation: z.ZodOptional<typeof spaceInvitationSchema>;
  resent: z.ZodOptional<z.ZodBoolean>;
  needsUpgrade: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  email: z.string(),
  status: invitationCreateStatusSchema,
  invitation: spaceInvitationSchema.optional(),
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
  role: typeof spaceInviteRoleSchema;
}> = z.object({
  id: spaceIdSchema,
  emails: z.array(z.string().trim().min(1).max(320)).min(1).max(50),
  role: spaceInviteRoleSchema,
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
  id: spaceIdSchema,
});

export const invitationActionInputSchema: z.ZodObject<{
  id: z.ZodString;
  invitationId: z.ZodString;
}> = z.object({
  id: spaceIdSchema,
  invitationId: spaceIdSchema,
});
export type InvitationActionInput = z.infer<typeof invitationActionInputSchema>;

export const revokeInvitationOutputSchema: z.ZodObject<{
  id: z.ZodString;
  email: z.ZodString;
  role: typeof spaceInviteRoleSchema;
}> = z.object({
  id: spaceIdSchema,
  email: z.string(),
  role: spaceInviteRoleSchema,
});
export type RevokeInvitationOutput = z.infer<typeof revokeInvitationOutputSchema>;

export const invitationTokenSchema: z.ZodString = z.string().min(1).max(256);

export const previewInvitationInputSchema: z.ZodObject<{
  token: z.ZodOptional<z.ZodString>;
  invitationId: z.ZodOptional<z.ZodString>;
}> = z
  .object({
    token: invitationTokenSchema.optional(),
    invitationId: spaceIdSchema.optional(),
  })
  .refine(({ token, invitationId }) => token !== undefined || invitationId !== undefined, {
    message: "Either token or invitationId is required",
  });
export type PreviewInvitationInput = z.infer<typeof previewInvitationInputSchema>;

export const invitationPreviewSpaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  color: typeof spaceColorSchema;
  memberCount: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  name: z.string(),
  color: spaceColorSchema,
  memberCount: z.number().int(),
});

export const invitationPreviewViewerSchema: z.ZodObject<{
  email: z.ZodString;
  name: z.ZodString;
  alreadyMember: z.ZodBoolean;
  emailMatches: z.ZodBoolean;
  canJoin: z.ZodBoolean;
  joinedSpaceName: z.ZodOptional<z.ZodString>;
}> = z.object({
  email: z.string(),
  name: z.string(),
  alreadyMember: z.boolean(),
  emailMatches: z.boolean(),
  canJoin: z.boolean(),
  joinedSpaceName: z.string().optional(),
});

/**
 * Public invitation preview by secret token (ADR-0052, board WebWorkspaceJoin). Dead-token states (`expired`, `revoked`)
 * intentionally omit Space name and member list; `expired` carries only the inviter's name so the person knows whom to ask.
 */
export const previewInvitationOutputSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      status: z.ZodLiteral<"pending">;
      invitationId: z.ZodString;
      space: typeof invitationPreviewSpaceSchema;
      role: typeof spaceInviteRoleSchema;
      invitedEmail: z.ZodString;
      inviterName: z.ZodString;
      members: z.ZodArray<z.ZodObject<{ name: z.ZodString }>>;
      expiresAt: z.ZodNumber;
      viewer: z.ZodOptional<typeof invitationPreviewViewerSchema>;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"alreadyMember">;
      space: typeof invitationPreviewSpaceSchema;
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
    invitationId: spaceIdSchema,
    space: invitationPreviewSpaceSchema,
    role: spaceInviteRoleSchema,
    invitedEmail: z.string(),
    inviterName: z.string(),
    members: z.array(z.object({ name: z.string() })),
    expiresAt: z.number().int(),
    viewer: invitationPreviewViewerSchema.optional(),
  }),
  z.object({
    status: z.literal("alreadyMember"),
    space: invitationPreviewSpaceSchema,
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
    invitationId: spaceIdSchema.optional(),
  })
  .refine(({ token, invitationId }) => token !== undefined || invitationId !== undefined, {
    message: "Either token or invitationId is required",
  });
export type RespondInvitationInput = z.infer<typeof respondInvitationInputSchema>;

export const acceptInvitationOutputSchema: z.ZodObject<{
  space: typeof spaceSchema;
  alreadyMember: z.ZodBoolean;
}> = z.object({
  space: spaceSchema,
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

export const getSpaceInviteLinkInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});
export type GetSpaceInviteLinkInput = z.infer<typeof getSpaceInviteLinkInputSchema>;

export const setSpaceInviteLinkInputSchema: z.ZodObject<{
  id: z.ZodString;
  enabled: z.ZodBoolean;
  role: z.ZodOptional<typeof spaceInviteRoleSchema>;
  expires: z.ZodOptional<typeof inviteLinkExpirySchema>;
}> = z.object({
  id: spaceIdSchema,
  enabled: z.boolean(),
  role: spaceInviteRoleSchema.optional(),
  expires: inviteLinkExpirySchema.optional(),
});
export type SetSpaceInviteLinkInput = z.infer<typeof setSpaceInviteLinkInputSchema>;

export const resetSpaceInviteLinkInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});
export type ResetSpaceInviteLinkInput = z.infer<typeof resetSpaceInviteLinkInputSchema>;

/**
 * Owner's view of a Space's reusable Invite link (ADR-0052, SIGO-588). `token` and `url` are returned only when the
 * link is newly turned on or reset because D1 stores only the SHA-256 `token_hash`.
 */
export const spaceInviteLinkSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ enabled: z.ZodLiteral<false> }>,
    z.ZodObject<{
      enabled: z.ZodLiteral<true>;
      role: typeof spaceInviteRoleSchema;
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
    role: spaceInviteRoleSchema,
    expires: inviteLinkExpirySchema,
    expiresAt: z.number().int().nullable(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
    token: invitationTokenSchema.optional(),
    url: z.string().optional(),
  }),
]);
export type SpaceInviteLink = z.infer<typeof spaceInviteLinkSchema>;

export const previewInviteLinkInputSchema: z.ZodObject<{ token: z.ZodString }> = z.object({
  token: invitationTokenSchema,
});
export type PreviewInviteLinkInput = z.infer<typeof previewInviteLinkInputSchema>;

export const inviteLinkPreviewViewerSchema: z.ZodObject<{
  email: z.ZodString;
  name: z.ZodString;
  alreadyMember: z.ZodBoolean;
  canJoin: z.ZodBoolean;
  joinedSpaceName: z.ZodOptional<z.ZodString>;
}> = z.object({
  email: z.string(),
  name: z.string(),
  alreadyMember: z.boolean(),
  canJoin: z.boolean(),
  joinedSpaceName: z.string().optional(),
});

/**
 * Public Invite link preview by secret token (ADR-0052, board WebWorkspaceJoin `source=link`).
 * Disabled, expired, or rotated tokens return `linkOff` without disclosing the Space name or members.
 */
export const previewInviteLinkOutputSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      status: z.ZodLiteral<"active">;
      space: typeof invitationPreviewSpaceSchema;
      role: typeof spaceInviteRoleSchema;
      members: z.ZodArray<z.ZodObject<{ name: z.ZodString }>>;
      expiresAt: z.ZodNullable<z.ZodNumber>;
      viewer: z.ZodOptional<typeof inviteLinkPreviewViewerSchema>;
    }>,
    z.ZodObject<{
      status: z.ZodLiteral<"alreadyMember">;
      space: typeof invitationPreviewSpaceSchema;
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
    space: invitationPreviewSpaceSchema,
    role: spaceInviteRoleSchema,
    members: z.array(z.object({ name: z.string() })),
    expiresAt: z.number().int().nullable(),
    viewer: inviteLinkPreviewViewerSchema.optional(),
  }),
  z.object({
    status: z.literal("alreadyMember"),
    space: invitationPreviewSpaceSchema,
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
 * Resource reference used to request access to a Space without knowing or disclosing the Space or item name
 * (ADR-0052, SIGO-589). Supports direct Space/Task/Page/Design links as well as expired/revoked invitation or
 * disabled/expired Invite link tokens.
 */
export const accessRequestTargetSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ kind: z.ZodLiteral<"space">; spaceId: z.ZodString }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"task">;
      spaceId: z.ZodString;
      resourceId: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"page">;
      spaceId: z.ZodString;
      resourceId: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"design">;
      spaceId: z.ZodString;
      resourceId: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{ kind: z.ZodLiteral<"invitation">; token: z.ZodString }>,
    z.ZodObject<{ kind: z.ZodLiteral<"inviteLink">; token: z.ZodString }>,
  ]
> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("space"), spaceId: spaceIdSchema }),
  z.object({
    kind: z.literal("task"),
    spaceId: spaceIdSchema,
    resourceId: spaceIdSchema.optional(),
  }),
  z.object({
    kind: z.literal("page"),
    spaceId: spaceIdSchema,
    resourceId: spaceIdSchema.optional(),
  }),
  z.object({
    kind: z.literal("design"),
    spaceId: spaceIdSchema,
    resourceId: spaceIdSchema.optional(),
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

/** Intentionally omits Space name, key, color, and item name so leaked links reveal nothing (ADR-0052). */
export const createAccessRequestOutputSchema: z.ZodObject<{
  id: z.ZodString;
  status: z.ZodLiteral<"pending">;
  createdAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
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
      spaceId: z.ZodString;
    }>,
  ]
> = z.discriminatedUnion("status", [
  z.object({ status: z.literal("none") }),
  z.object({ status: z.literal("pending"), id: spaceIdSchema, createdAt: z.number().int() }),
  z.object({ status: z.literal("alreadyMember"), spaceId: spaceIdSchema }),
]);
export type AccessRequestStatusOutput = z.infer<typeof accessRequestStatusOutputSchema>;

export const withdrawAccessRequestInputSchema: z.ZodObject<{ requestId: z.ZodString }> = z.object({
  requestId: spaceIdSchema,
});
export type WithdrawAccessRequestInput = z.infer<typeof withdrawAccessRequestInputSchema>;

export const withdrawAccessRequestOutputSchema: z.ZodObject<{ withdrawn: z.ZodLiteral<true> }> =
  z.object({
    withdrawn: z.literal(true),
  });
export type WithdrawAccessRequestOutput = z.infer<typeof withdrawAccessRequestOutputSchema>;

export const listAccessRequestsInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});

/** One pending Access request shown in the Share popover and Space settings > Members > Pending. */
export const spaceAccessRequestSchema: z.ZodObject<{
  id: z.ZodString;
  spaceId: z.ZodString;
  accountId: z.ZodString;
  requesterName: z.ZodString;
  requesterEmail: z.ZodString;
  message: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  spaceId: spaceIdSchema,
  accountId: accountIdSchema,
  requesterName: z.string(),
  requesterEmail: z.string(),
  message: z.string().nullable(),
  createdAt: z.number().int(),
});
export type SpaceAccessRequest = z.infer<typeof spaceAccessRequestSchema>;

export const spaceAccessRequestListSchema: z.ZodArray<typeof spaceAccessRequestSchema> =
  z.array(spaceAccessRequestSchema);

export const approveAccessRequestInputSchema: z.ZodObject<{
  id: z.ZodString;
  requestId: z.ZodString;
  role: z.ZodOptional<typeof spaceInviteRoleSchema>;
}> = z.object({
  id: spaceIdSchema,
  requestId: spaceIdSchema,
  role: spaceInviteRoleSchema.optional(),
});
export type ApproveAccessRequestInput = z.infer<typeof approveAccessRequestInputSchema>;

export const approveAccessRequestOutputSchema: z.ZodObject<{
  id: z.ZodString;
  status: z.ZodLiteral<"approved">;
  role: typeof spaceInviteRoleSchema;
  alreadyDecided: z.ZodBoolean;
}> = z.object({
  id: spaceIdSchema,
  status: z.literal("approved"),
  role: spaceInviteRoleSchema,
  alreadyDecided: z.boolean(),
});
export type ApproveAccessRequestOutput = z.infer<typeof approveAccessRequestOutputSchema>;

export const declineAccessRequestInputSchema: z.ZodObject<{
  id: z.ZodString;
  requestId: z.ZodString;
}> = z.object({
  id: spaceIdSchema,
  requestId: spaceIdSchema,
});
export type DeclineAccessRequestInput = z.infer<typeof declineAccessRequestInputSchema>;

export const declineAccessRequestOutputSchema: z.ZodObject<{
  id: z.ZodString;
  status: z.ZodLiteral<"declined">;
}> = z.object({
  id: spaceIdSchema,
  status: z.literal("declined"),
});
export type DeclineAccessRequestOutput = z.infer<typeof declineAccessRequestOutputSchema>;

export const setSpaceMemberRoleInputSchema: z.ZodObject<{
  id: z.ZodString;
  accountId: z.ZodString;
  role: typeof assignableSpaceRoleSchema;
}> = z.object({
  id: spaceIdSchema,
  accountId: accountIdSchema,
  role: assignableSpaceRoleSchema,
});
export type SetSpaceMemberRoleInput = z.infer<typeof setSpaceMemberRoleInputSchema>;

export const removeSpaceMemberInputSchema: z.ZodObject<{
  id: z.ZodString;
  accountId: z.ZodString;
  reassignTasksTo: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: spaceIdSchema,
  accountId: accountIdSchema,
  reassignTasksTo: accountIdSchema.optional(),
});
export type RemoveSpaceMemberInput = z.infer<typeof removeSpaceMemberInputSchema>;

export const removeSpaceMemberOutputSchema: z.ZodObject<{ removed: z.ZodBoolean }> = z.object({
  removed: z.boolean(),
});
export type RemoveSpaceMemberOutput = z.infer<typeof removeSpaceMemberOutputSchema>;

export const leaveSpaceInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});
export type LeaveSpaceInput = z.infer<typeof leaveSpaceInputSchema>;

export const leaveSpaceOutputSchema: z.ZodObject<{ left: z.ZodBoolean }> = z.object({
  left: z.boolean(),
});
export type LeaveSpaceOutput = z.infer<typeof leaveSpaceOutputSchema>;

export const listSpaceMemberEventsInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});

export const spaceMemberEventKindSchema: z.ZodEnum<{
  invited: "invited";
  joined: "joined";
  left: "left";
  removed: "removed";
  role_changed: "role_changed";
  transferred: "transferred";
}> = z.enum(["invited", "joined", "left", "removed", "role_changed", "transferred"]);
export type SpaceMemberEventKind = z.infer<typeof spaceMemberEventKindSchema>;

/** One membership history event shown to the Space Owner (ADR-0052, last 20 events, newest first). */
export const spaceMemberEventSchema: z.ZodObject<{
  id: z.ZodString;
  kind: typeof spaceMemberEventKindSchema;
  actorAccountId: z.ZodNullable<z.ZodString>;
  actorName: z.ZodNullable<z.ZodString>;
  subjectAccountId: z.ZodNullable<z.ZodString>;
  subjectName: z.ZodNullable<z.ZodString>;
  subjectEmail: z.ZodNullable<z.ZodString>;
  role: z.ZodNullable<typeof spaceRoleSchema>;
  via: z.ZodNullable<typeof spaceMemberViaSchema>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string(),
  kind: spaceMemberEventKindSchema,
  actorAccountId: z.string().nullable(),
  actorName: z.string().nullable(),
  subjectAccountId: z.string().nullable(),
  subjectName: z.string().nullable(),
  subjectEmail: z.string().nullable(),
  role: spaceRoleSchema.nullable(),
  via: spaceMemberViaSchema.nullable(),
  createdAt: z.number().int(),
});
export type SpaceMemberEvent = z.infer<typeof spaceMemberEventSchema>;

export const spaceMemberEventListSchema: z.ZodArray<typeof spaceMemberEventSchema> =
  z.array(spaceMemberEventSchema);

export const spaceMemberImpactInputSchema: z.ZodObject<{
  id: z.ZodString;
  accountId: z.ZodString;
}> = z.object({
  id: spaceIdSchema,
  accountId: accountIdSchema,
});
export type SpaceMemberImpactInput = z.infer<typeof spaceMemberImpactInputSchema>;

/** Counts of consequences that apply if a member is removed, leaves, or is demoted to Guest. */
export const spaceMemberImpactSchema: z.ZodObject<{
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
export type SpaceMemberImpact = z.infer<typeof spaceMemberImpactSchema>;

/** Minimal Space identity carried by account-level Inbox items and informational notifications. */
export const spaceInboxSpaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  color: typeof spaceColorSchema;
}> = z.object({
  id: spaceIdSchema,
  name: z.string(),
  color: spaceColorSchema,
});
export type SpaceInboxSpace = z.infer<typeof spaceInboxSpaceSchema>;

/**
 * Pending email invitation surfaced in the invitee's Inbox `Needs you` group when their verified email matches
 * (ADR-0052, SIGO-586). Derived live from `space_invitations`; resolves on every device once accepted or declined.
 */
export const spaceInboxInvitationItemSchema: z.ZodObject<{
  kind: z.ZodLiteral<"invitation">;
  id: z.ZodString;
  space: typeof spaceInboxSpaceSchema;
  inviterName: z.ZodString;
  role: typeof spaceInviteRoleSchema;
  canJoin: z.ZodBoolean;
  createdAt: z.ZodNumber;
  expiresAt: z.ZodNumber;
}> = z.object({
  kind: z.literal("invitation"),
  id: spaceIdSchema,
  space: spaceInboxSpaceSchema,
  inviterName: z.string(),
  role: spaceInviteRoleSchema,
  canJoin: z.boolean(),
  createdAt: z.number().int(),
  expiresAt: z.number().int(),
});
export type SpaceInboxInvitationItem = z.infer<typeof spaceInboxInvitationItemSchema>;

/**
 * Pending non-member Access request surfaced in Inbox `Needs you` for every member who can invite
 * (Owner always; Member while `Members can invite` is on; never Guests). Derived live from `space_access_requests`.
 */
export const spaceInboxAccessRequestItemSchema: z.ZodObject<{
  kind: z.ZodLiteral<"access_request">;
  id: z.ZodString;
  space: typeof spaceInboxSpaceSchema;
  requester: z.ZodObject<{
    accountId: z.ZodString;
    name: z.ZodString;
    email: z.ZodString;
  }>;
  message: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  kind: z.literal("access_request"),
  id: spaceIdSchema,
  space: spaceInboxSpaceSchema,
  requester: z.object({
    accountId: accountIdSchema,
    name: z.string(),
    email: z.string(),
  }),
  message: z.string().nullable(),
  createdAt: z.number().int(),
});
export type SpaceInboxAccessRequestItem = z.infer<typeof spaceInboxAccessRequestItemSchema>;

/**
 * Pending ownership transfer surfaced in the designated Member's Inbox `Needs you` group (ADR-0046, ADR-0052).
 * Derived live from `space_ownership_transfers`; resolves across every device once accepted, declined, or canceled.
 */
export const spaceInboxOwnershipTransferItemSchema: z.ZodObject<{
  kind: z.ZodLiteral<"ownership_transfer">;
  id: z.ZodString;
  space: typeof spaceInboxSpaceSchema;
  fromName: z.ZodString;
  canOwn: z.ZodBoolean;
  ownedSpaceCount: z.ZodNumber;
  createdAt: z.ZodNumber;
}> = z.object({
  kind: z.literal("ownership_transfer"),
  id: spaceIdSchema,
  space: spaceInboxSpaceSchema,
  fromName: z.string(),
  canOwn: z.boolean(),
  ownedSpaceCount: z.number().int().min(0),
  createdAt: z.number().int(),
});
export type SpaceInboxOwnershipTransferItem = z.infer<typeof spaceInboxOwnershipTransferItemSchema>;

/** Actionable Space items in the account-level Inbox `Needs you` group (ADR-0052). */
export const spaceInboxItemSchema: z.ZodDiscriminatedUnion<
  [
    typeof spaceInboxInvitationItemSchema,
    typeof spaceInboxAccessRequestItemSchema,
    typeof spaceInboxOwnershipTransferItemSchema,
  ]
> = z.discriminatedUnion("kind", [
  spaceInboxInvitationItemSchema,
  spaceInboxAccessRequestItemSchema,
  spaceInboxOwnershipTransferItemSchema,
]);
export type SpaceInboxItem = z.infer<typeof spaceInboxItemSchema>;

export const invitationAcceptedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"invitation_accepted">;
  space: typeof spaceInboxSpaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  kind: z.literal("invitation_accepted"),
  space: spaceInboxSpaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type InvitationAcceptedNotification = z.infer<typeof invitationAcceptedNotificationSchema>;

export const removedFromSpaceNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"removed_from_space">;
  space: typeof spaceInboxSpaceSchema;
  createdAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  kind: z.literal("removed_from_space"),
  space: spaceInboxSpaceSchema,
  createdAt: z.number().int(),
});
export type RemovedFromSpaceNotification = z.infer<typeof removedFromSpaceNotificationSchema>;

export const accessRequestApprovedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"access_request_approved">;
  space: typeof spaceInboxSpaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  kind: z.literal("access_request_approved"),
  space: spaceInboxSpaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type AccessRequestApprovedNotification = z.infer<
  typeof accessRequestApprovedNotificationSchema
>;

export const accessRequestDeclinedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"access_request_declined">;
  space: typeof spaceInboxSpaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  kind: z.literal("access_request_declined"),
  space: spaceInboxSpaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type AccessRequestDeclinedNotification = z.infer<
  typeof accessRequestDeclinedNotificationSchema
>;

export const transferAcceptedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"transfer_accepted">;
  space: typeof spaceInboxSpaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  kind: z.literal("transfer_accepted"),
  space: spaceInboxSpaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type TransferAcceptedNotification = z.infer<typeof transferAcceptedNotificationSchema>;

export const transferDeclinedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"transfer_declined">;
  space: typeof spaceInboxSpaceSchema;
  actorName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  kind: z.literal("transfer_declined"),
  space: spaceInboxSpaceSchema,
  actorName: z.string(),
  createdAt: z.number().int(),
});
export type TransferDeclinedNotification = z.infer<typeof transferDeclinedNotificationSchema>;

/** Unread account-level informational notifications shown in Inbox `Done` and cleared when read (ADR-0052). */
export const accountNotificationSchema: z.ZodDiscriminatedUnion<
  [
    typeof invitationAcceptedNotificationSchema,
    typeof removedFromSpaceNotificationSchema,
    typeof accessRequestApprovedNotificationSchema,
    typeof accessRequestDeclinedNotificationSchema,
    typeof transferAcceptedNotificationSchema,
    typeof transferDeclinedNotificationSchema,
  ]
> = z.discriminatedUnion("kind", [
  invitationAcceptedNotificationSchema,
  removedFromSpaceNotificationSchema,
  accessRequestApprovedNotificationSchema,
  accessRequestDeclinedNotificationSchema,
  transferAcceptedNotificationSchema,
  transferDeclinedNotificationSchema,
]);
export type AccountNotification = z.infer<typeof accountNotificationSchema>;

/** Active pending ownership transfer for a Space as seen by its Owner (ADR-0046, ADR-0052). */
export const spaceOwnershipTransferSchema: z.ZodObject<{
  id: z.ZodString;
  spaceId: z.ZodString;
  fromAccountId: z.ZodString;
  fromName: z.ZodString;
  toAccountId: z.ZodString;
  toName: z.ZodString;
  createdAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  spaceId: spaceIdSchema,
  fromAccountId: accountIdSchema,
  fromName: z.string(),
  toAccountId: accountIdSchema,
  toName: z.string(),
  createdAt: z.number().int(),
});
export type SpaceOwnershipTransfer = z.infer<typeof spaceOwnershipTransferSchema>;

export const nullableSpaceOwnershipTransferSchema: z.ZodNullable<
  typeof spaceOwnershipTransferSchema
> = spaceOwnershipTransferSchema.nullable();

export const getSpaceTransferInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});
export type GetSpaceTransferInput = z.infer<typeof getSpaceTransferInputSchema>;

export const createSpaceTransferInputSchema: z.ZodObject<{
  id: z.ZodString;
  toAccountId: z.ZodString;
}> = z.object({
  id: spaceIdSchema,
  toAccountId: accountIdSchema,
});
export type CreateSpaceTransferInput = z.infer<typeof createSpaceTransferInputSchema>;

export const cancelSpaceTransferInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: spaceIdSchema,
});
export type CancelSpaceTransferInput = z.infer<typeof cancelSpaceTransferInputSchema>;

export const cancelSpaceTransferOutputSchema: z.ZodObject<{ canceled: z.ZodBoolean }> = z.object({
  canceled: z.boolean(),
});
export type CancelSpaceTransferOutput = z.infer<typeof cancelSpaceTransferOutputSchema>;

export const respondSpaceTransferInputSchema: z.ZodObject<{
  id: z.ZodString;
  transferId: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: spaceIdSchema,
  transferId: spaceIdSchema.optional(),
});
export type RespondSpaceTransferInput = z.infer<typeof respondSpaceTransferInputSchema>;

export const acceptSpaceTransferOutputSchema: z.ZodObject<{ space: typeof spaceSchema }> = z.object(
  {
    space: spaceSchema,
  },
);
export type AcceptSpaceTransferOutput = z.infer<typeof acceptSpaceTransferOutputSchema>;

export const declineSpaceTransferOutputSchema: z.ZodObject<{ declined: z.ZodLiteral<true> }> =
  z.object({
    declined: z.literal(true),
  });
export type DeclineSpaceTransferOutput = z.infer<typeof declineSpaceTransferOutputSchema>;

export const spaceInboxOutputSchema: z.ZodObject<{
  items: z.ZodArray<typeof spaceInboxItemSchema>;
  notifications: z.ZodArray<typeof accountNotificationSchema>;
}> = z.object({
  items: z.array(spaceInboxItemSchema),
  notifications: z.array(accountNotificationSchema),
});
export type SpaceInboxOutput = z.infer<typeof spaceInboxOutputSchema>;

export const markNotificationReadInputSchema: z.ZodObject<{ notificationId: z.ZodString }> =
  z.object({
    notificationId: spaceIdSchema,
  });
export type MarkNotificationReadInput = z.infer<typeof markNotificationReadInputSchema>;

export const markNotificationReadOutputSchema: z.ZodObject<{
  id: z.ZodString;
  readAt: z.ZodNumber;
}> = z.object({
  id: spaceIdSchema,
  readAt: z.number().int(),
});
export type MarkNotificationReadOutput = z.infer<typeof markNotificationReadOutputSchema>;

/**
 * Typed Space errors. `NOT_FOUND` covers non-members, deleted Spaces, and unknown ids alike so existence is never disclosed.
 * `VERSION_CONFLICT` carries the latest Space as `data` so the client can show it instead of overwriting it.
 * `RESTORE_EXPIRED` answers a restore after the restore window, until the purge removes the Space (then `NOT_FOUND`).
 * `GUEST_READ_ONLY` answers any write a Guest attempts: Guests view, comment, and review, but never change a Space.
 */
export const SPACE_ERROR_CODES = {
  notFound: "NOT_FOUND",
  keyTaken: "SPACE_KEY_TAKEN",
  limitReached: "SPACE_LIMIT_REACHED",
  memberLimitReached: "SPACE_MEMBER_LIMIT_REACHED",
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

export type SpaceErrorMap = {
  NOT_FOUND: ErrorMapItem<Schema<unknown, unknown>>;
  SPACE_KEY_TAKEN: ErrorMapItem<Schema<unknown, unknown>>;
  SPACE_LIMIT_REACHED: ErrorMapItem<Schema<unknown, unknown>>;
  SPACE_MEMBER_LIMIT_REACHED: ErrorMapItem<Schema<unknown, unknown>>;
  JOIN_LIMIT_REACHED: ErrorMapItem<Schema<unknown, unknown>>;
  ENTITLEMENT_REQUIRED: ErrorMapItem<Schema<unknown, unknown>>;
  OWNER_ONLY: ErrorMapItem<Schema<unknown, unknown>>;
  GUEST_READ_ONLY: ErrorMapItem<Schema<unknown, unknown>>;
  VERSION_CONFLICT: ErrorMapItem<typeof spaceSchema>;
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

const spaceErrors: SpaceErrorMap = {
  NOT_FOUND: { status: 404, message: "Space not found" },
  SPACE_KEY_TAKEN: { status: 409, message: "Space key is already used by another of your Spaces" },
  SPACE_LIMIT_REACHED: { status: 409, message: "Space limit reached" },
  SPACE_MEMBER_LIMIT_REACHED: {
    status: 409,
    message: "This Space has reached its member limit",
  },
  JOIN_LIMIT_REACHED: {
    status: 409,
    message: "You have reached your plan limit for joining Spaces as a Member",
  },
  ENTITLEMENT_REQUIRED: { status: 402, message: "A Space entitlement is required" },
  OWNER_ONLY: { status: 403, message: "Only the Space Owner can do this" },
  GUEST_READ_ONLY: { status: 403, message: "Guests can view, comment, and review, but can't edit" },
  VERSION_CONFLICT: {
    status: 409,
    message: "The Space changed since you last loaded it",
    data: spaceSchema,
  },
  RESTORE_EXPIRED: { status: 410, message: "The restore window for this Space has ended" },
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
      "The Space Owner can't leave or be removed. Transfer ownership or delete the Space instead",
  },
  OWNER_ROLE_IMMUTABLE: {
    status: 409,
    message: "The Space Owner's role can only change through ownership transfer",
  },
  INVALID_REASSIGN_TARGET: {
    status: 400,
    message: "Open Tasks can only be reassigned to an active member who can edit",
  },
  ALREADY_MEMBER: {
    status: 409,
    message: "You are already a member of this Space",
  },
  ACCESS_REQUEST_RATE_LIMITED: {
    status: 429,
    message: "You can only request access to this Space once every 24 hours",
  },
  ACCESS_REQUEST_ALREADY_PENDING: {
    status: 409,
    message: "You already have a pending access request for this Space",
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
    message: "This Space already has a pending ownership transfer",
  },
  TRANSFER_NOT_PENDING: {
    status: 409,
    message: "This ownership transfer is no longer pending",
  },
};

export type SpacesContract = {
  create: ContractProcedure<typeof createSpaceInputSchema, typeof spaceSchema, SpaceErrorMap, Meta>;
  list: ContractProcedure<Schema<unknown, unknown>, typeof spaceListSchema, SpaceErrorMap, Meta>;
  get: ContractProcedure<typeof getSpaceInputSchema, typeof spaceSchema, SpaceErrorMap, Meta>;
  update: ContractProcedure<typeof updateSpaceInputSchema, typeof spaceSchema, SpaceErrorMap, Meta>;
  delete: ContractProcedure<
    typeof deleteSpaceInputSchema,
    typeof deletedSpaceSchema,
    SpaceErrorMap,
    Meta
  >;
  listDeleted: ContractProcedure<
    Schema<unknown, unknown>,
    typeof deletedSpaceListSchema,
    SpaceErrorMap,
    Meta
  >;
  collaborators: ContractProcedure<
    Schema<unknown, unknown>,
    typeof spaceCollaboratorListSchema,
    SpaceErrorMap,
    Meta
  >;
  restore: ContractProcedure<
    typeof restoreSpaceInputSchema,
    typeof spaceSchema,
    SpaceErrorMap,
    Meta
  >;
  leave: ContractProcedure<
    typeof leaveSpaceInputSchema,
    typeof leaveSpaceOutputSchema,
    SpaceErrorMap,
    Meta
  >;
  members: {
    list: ContractProcedure<
      typeof listSpaceMembersInputSchema,
      typeof spaceMemberListSchema,
      SpaceErrorMap,
      Meta
    >;
    events: ContractProcedure<
      typeof listSpaceMemberEventsInputSchema,
      typeof spaceMemberEventListSchema,
      SpaceErrorMap,
      Meta
    >;
    impact: ContractProcedure<
      typeof spaceMemberImpactInputSchema,
      typeof spaceMemberImpactSchema,
      SpaceErrorMap,
      Meta
    >;
    setRole: ContractProcedure<
      typeof setSpaceMemberRoleInputSchema,
      typeof spaceMemberSchema,
      SpaceErrorMap,
      Meta
    >;
    remove: ContractProcedure<
      typeof removeSpaceMemberInputSchema,
      typeof removeSpaceMemberOutputSchema,
      SpaceErrorMap,
      Meta
    >;
  };
  invitations: {
    create: ContractProcedure<
      typeof createInvitationsInputSchema,
      typeof createInvitationsOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    check: ContractProcedure<
      typeof checkInvitationsInputSchema,
      typeof checkInvitationsOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    list: ContractProcedure<
      typeof listInvitationsInputSchema,
      typeof spaceInvitationListSchema,
      SpaceErrorMap,
      Meta
    >;
    revoke: ContractProcedure<
      typeof invitationActionInputSchema,
      typeof revokeInvitationOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    resend: ContractProcedure<
      typeof invitationActionInputSchema,
      typeof spaceInvitationSchema,
      SpaceErrorMap,
      Meta
    >;
    preview: ContractProcedure<
      typeof previewInvitationInputSchema,
      typeof previewInvitationOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    accept: ContractProcedure<
      typeof respondInvitationInputSchema,
      typeof acceptInvitationOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    decline: ContractProcedure<
      typeof respondInvitationInputSchema,
      typeof declineInvitationOutputSchema,
      SpaceErrorMap,
      Meta
    >;
  };
  inviteLink: {
    get: ContractProcedure<
      typeof getSpaceInviteLinkInputSchema,
      typeof spaceInviteLinkSchema,
      SpaceErrorMap,
      Meta
    >;
    set: ContractProcedure<
      typeof setSpaceInviteLinkInputSchema,
      typeof spaceInviteLinkSchema,
      SpaceErrorMap,
      Meta
    >;
    reset: ContractProcedure<
      typeof resetSpaceInviteLinkInputSchema,
      typeof spaceInviteLinkSchema,
      SpaceErrorMap,
      Meta
    >;
    preview: ContractProcedure<
      typeof previewInviteLinkInputSchema,
      typeof previewInviteLinkOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    join: ContractProcedure<
      typeof joinInviteLinkInputSchema,
      typeof joinInviteLinkOutputSchema,
      SpaceErrorMap,
      Meta
    >;
  };
  accessRequests: {
    create: ContractProcedure<
      typeof createAccessRequestInputSchema,
      typeof createAccessRequestOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    status: ContractProcedure<
      typeof accessRequestStatusInputSchema,
      typeof accessRequestStatusOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    withdraw: ContractProcedure<
      typeof withdrawAccessRequestInputSchema,
      typeof withdrawAccessRequestOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    list: ContractProcedure<
      typeof listAccessRequestsInputSchema,
      typeof spaceAccessRequestListSchema,
      SpaceErrorMap,
      Meta
    >;
    approve: ContractProcedure<
      typeof approveAccessRequestInputSchema,
      typeof approveAccessRequestOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    decline: ContractProcedure<
      typeof declineAccessRequestInputSchema,
      typeof declineAccessRequestOutputSchema,
      SpaceErrorMap,
      Meta
    >;
  };
  inbox: {
    list: ContractProcedure<
      Schema<unknown, unknown>,
      typeof spaceInboxOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    markNotificationRead: ContractProcedure<
      typeof markNotificationReadInputSchema,
      typeof markNotificationReadOutputSchema,
      SpaceErrorMap,
      Meta
    >;
  };
  transfer: {
    get: ContractProcedure<
      typeof getSpaceTransferInputSchema,
      typeof nullableSpaceOwnershipTransferSchema,
      SpaceErrorMap,
      Meta
    >;
    create: ContractProcedure<
      typeof createSpaceTransferInputSchema,
      typeof spaceOwnershipTransferSchema,
      SpaceErrorMap,
      Meta
    >;
    cancel: ContractProcedure<
      typeof cancelSpaceTransferInputSchema,
      typeof cancelSpaceTransferOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    accept: ContractProcedure<
      typeof respondSpaceTransferInputSchema,
      typeof acceptSpaceTransferOutputSchema,
      SpaceErrorMap,
      Meta
    >;
    decline: ContractProcedure<
      typeof respondSpaceTransferInputSchema,
      typeof declineSpaceTransferOutputSchema,
      SpaceErrorMap,
      Meta
    >;
  };
};

const base = oc.errors(spaceErrors);

/** The Space oRPC contract; the server implements it and clients derive typed calls and React Query options from it. */
export const spacesContract: SpacesContract = {
  create: base
    .route({ method: "POST", path: "/spaces", successStatus: 201 })
    .input(createSpaceInputSchema)
    .output(spaceSchema),
  list: base.route({ method: "GET", path: "/spaces" }).output(spaceListSchema),
  get: base
    .route({ method: "GET", path: "/spaces/{id}" })
    .input(getSpaceInputSchema)
    .output(spaceSchema),
  update: base
    .route({ method: "PUT", path: "/spaces/{id}" })
    .input(updateSpaceInputSchema)
    .output(spaceSchema),
  // `version` travels in the JSON body: the oRPC OpenAPI link sends a body for every non-GET method, the server decodes
  // it, and the Desktop IPC proxy forwards it (verified by SIGO-478 tests).
  delete: base
    .route({ method: "DELETE", path: "/spaces/{id}" })
    .input(deleteSpaceInputSchema)
    .output(deletedSpaceSchema),
  // Static `/spaces/deleted` and `/spaces/collaborators` win over `/spaces/{id}` in the router (covered by the HTTP tests).
  listDeleted: base
    .route({ method: "GET", path: "/spaces/deleted" })
    .output(deletedSpaceListSchema),
  collaborators: base
    .route({ method: "GET", path: "/spaces/collaborators" })
    .output(spaceCollaboratorListSchema),
  restore: base
    .route({ method: "POST", path: "/spaces/{id}/restore" })
    .input(restoreSpaceInputSchema)
    .output(spaceSchema),
  leave: base
    .route({ method: "POST", path: "/spaces/{id}/leave" })
    .input(leaveSpaceInputSchema)
    .output(leaveSpaceOutputSchema),
  members: {
    list: base
      .route({ method: "GET", path: "/spaces/{id}/members" })
      .input(listSpaceMembersInputSchema)
      .output(spaceMemberListSchema),
    events: base
      .route({ method: "GET", path: "/spaces/{id}/members/events" })
      .input(listSpaceMemberEventsInputSchema)
      .output(spaceMemberEventListSchema),
    impact: base
      .route({ method: "GET", path: "/spaces/{id}/members/{accountId}/impact" })
      .input(spaceMemberImpactInputSchema)
      .output(spaceMemberImpactSchema),
    setRole: base
      .route({ method: "PUT", path: "/spaces/{id}/members/{accountId}/role" })
      .input(setSpaceMemberRoleInputSchema)
      .output(spaceMemberSchema),
    remove: base
      .route({ method: "DELETE", path: "/spaces/{id}/members/{accountId}" })
      .input(removeSpaceMemberInputSchema)
      .output(removeSpaceMemberOutputSchema),
  },
  invitations: {
    create: base
      .route({ method: "POST", path: "/spaces/{id}/invitations" })
      .input(createInvitationsInputSchema)
      .output(createInvitationsOutputSchema),
    check: base
      .route({ method: "POST", path: "/spaces/{id}/invitations/check" })
      .input(checkInvitationsInputSchema)
      .output(checkInvitationsOutputSchema),
    list: base
      .route({ method: "GET", path: "/spaces/{id}/invitations" })
      .input(listInvitationsInputSchema)
      .output(spaceInvitationListSchema),
    revoke: base
      .route({ method: "POST", path: "/spaces/{id}/invitations/{invitationId}/revoke" })
      .input(invitationActionInputSchema)
      .output(revokeInvitationOutputSchema),
    resend: base
      .route({ method: "POST", path: "/spaces/{id}/invitations/{invitationId}/resend" })
      .input(invitationActionInputSchema)
      .output(spaceInvitationSchema),
    preview: base
      .route({ method: "POST", path: "/spaces/invitations/preview" })
      .input(previewInvitationInputSchema)
      .output(previewInvitationOutputSchema),
    accept: base
      .route({ method: "POST", path: "/spaces/invitations/accept" })
      .input(respondInvitationInputSchema)
      .output(acceptInvitationOutputSchema),
    decline: base
      .route({ method: "POST", path: "/spaces/invitations/decline" })
      .input(respondInvitationInputSchema)
      .output(declineInvitationOutputSchema),
  },
  inviteLink: {
    get: base
      .route({ method: "GET", path: "/spaces/{id}/invite-link" })
      .input(getSpaceInviteLinkInputSchema)
      .output(spaceInviteLinkSchema),
    set: base
      .route({ method: "PUT", path: "/spaces/{id}/invite-link" })
      .input(setSpaceInviteLinkInputSchema)
      .output(spaceInviteLinkSchema),
    reset: base
      .route({ method: "POST", path: "/spaces/{id}/invite-link/reset" })
      .input(resetSpaceInviteLinkInputSchema)
      .output(spaceInviteLinkSchema),
    preview: base
      .route({ method: "POST", path: "/spaces/invite-link/preview" })
      .input(previewInviteLinkInputSchema)
      .output(previewInviteLinkOutputSchema),
    join: base
      .route({ method: "POST", path: "/spaces/invite-link/join" })
      .input(joinInviteLinkInputSchema)
      .output(joinInviteLinkOutputSchema),
  },
  accessRequests: {
    // Static `/spaces/access-requests` routes win over `/spaces/{id}` in the oRPC OpenAPI router.
    create: base
      .route({ method: "POST", path: "/spaces/access-requests", successStatus: 201 })
      .input(createAccessRequestInputSchema)
      .output(createAccessRequestOutputSchema),
    status: base
      .route({ method: "POST", path: "/spaces/access-requests/status" })
      .input(accessRequestStatusInputSchema)
      .output(accessRequestStatusOutputSchema),
    withdraw: base
      .route({ method: "POST", path: "/spaces/access-requests/{requestId}/withdraw" })
      .input(withdrawAccessRequestInputSchema)
      .output(withdrawAccessRequestOutputSchema),
    list: base
      .route({ method: "GET", path: "/spaces/{id}/access-requests" })
      .input(listAccessRequestsInputSchema)
      .output(spaceAccessRequestListSchema),
    approve: base
      .route({ method: "POST", path: "/spaces/{id}/access-requests/{requestId}/approve" })
      .input(approveAccessRequestInputSchema)
      .output(approveAccessRequestOutputSchema),
    decline: base
      .route({ method: "POST", path: "/spaces/{id}/access-requests/{requestId}/decline" })
      .input(declineAccessRequestInputSchema)
      .output(declineAccessRequestOutputSchema),
  },
  inbox: {
    // Static `/spaces/inbox` wins over `/spaces/{id}` in the oRPC OpenAPI router.
    list: base.route({ method: "GET", path: "/spaces/inbox" }).output(spaceInboxOutputSchema),
    markNotificationRead: base
      .route({ method: "POST", path: "/spaces/inbox/notifications/{notificationId}/read" })
      .input(markNotificationReadInputSchema)
      .output(markNotificationReadOutputSchema),
  },
  transfer: {
    get: base
      .route({ method: "GET", path: "/spaces/{id}/transfer" })
      .input(getSpaceTransferInputSchema)
      .output(nullableSpaceOwnershipTransferSchema),
    create: base
      .route({ method: "POST", path: "/spaces/{id}/transfer", successStatus: 201 })
      .input(createSpaceTransferInputSchema)
      .output(spaceOwnershipTransferSchema),
    cancel: base
      .route({ method: "POST", path: "/spaces/{id}/transfer/cancel" })
      .input(cancelSpaceTransferInputSchema)
      .output(cancelSpaceTransferOutputSchema),
    accept: base
      .route({ method: "POST", path: "/spaces/{id}/transfer/accept" })
      .input(respondSpaceTransferInputSchema)
      .output(acceptSpaceTransferOutputSchema),
    decline: base
      .route({ method: "POST", path: "/spaces/{id}/transfer/decline" })
      .input(respondSpaceTransferInputSchema)
      .output(declineSpaceTransferOutputSchema),
  },
};

/** True when `pathname` belongs to the Space API (the API Worker mounts the oRPC handler only for these). */
export function isSpacesPath(pathname: string): boolean {
  return pathname === SPACES_PATH || pathname.startsWith(`${SPACES_PATH}/`);
}

export { suggestSpaceKey, isValidSpaceKey, defaultSpaceColor } from "./domain/space-key.ts";
export {
  FORMER_MEMBER_LABEL,
  resolveSpaceAuthor,
  type SpaceAuthor,
} from "./domain/space-author.ts";
