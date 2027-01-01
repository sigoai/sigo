import { z } from "zod";

import { workspaceColorSchema } from "../domain/workspace-color.ts";
import { accountIdSchema, workspaceIdSchema, workspaceInviteRoleSchema } from "./foundation.ts";

// The account-level Workspace Inbox: actionable rows that need a person (invitation, Access request,
// ownership transfer) and informational notifications that clear when read (ADR-0052).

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

export const memberPausedNotificationSchema: z.ZodObject<
  Omit<typeof invitationAcceptedNotificationSchema.shape, "kind"> & {
    kind: z.ZodLiteral<"member_paused">;
  }
> = invitationAcceptedNotificationSchema.extend({ kind: z.literal("member_paused") });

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

const explainerPublicRemovedNotificationSchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodLiteral<"explainer_public_removed">;
  explainerId: z.ZodUUID;
  createdAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  kind: z.literal("explainer_public_removed"),
  explainerId: z.uuid(),
  createdAt: z.number().int(),
});

/** Unread account-level informational notifications shown in Inbox `Done` and cleared when read (ADR-0052). */
export const accountNotificationSchema: z.ZodDiscriminatedUnion<
  [
    typeof invitationAcceptedNotificationSchema,
    typeof removedFromWorkspaceNotificationSchema,
    typeof memberPausedNotificationSchema,
    typeof accessRequestApprovedNotificationSchema,
    typeof accessRequestDeclinedNotificationSchema,
    typeof transferAcceptedNotificationSchema,
    typeof transferDeclinedNotificationSchema,
    typeof explainerPublicRemovedNotificationSchema,
  ]
> = z.discriminatedUnion("kind", [
  invitationAcceptedNotificationSchema,
  removedFromWorkspaceNotificationSchema,
  memberPausedNotificationSchema,
  accessRequestApprovedNotificationSchema,
  accessRequestDeclinedNotificationSchema,
  transferAcceptedNotificationSchema,
  transferDeclinedNotificationSchema,
  explainerPublicRemovedNotificationSchema,
]);
export type AccountNotification = z.infer<typeof accountNotificationSchema>;

const mentionDocument: z.ZodObject<{
  kind: z.ZodLiteral<"document">;
  id: z.ZodString;
  title: z.ZodString;
}> = z.object({ kind: z.literal("document"), id: z.string().min(1), title: z.string() });
const mentionTask = z.object({ kind: z.literal("task"), id: z.string().min(1), title: z.string() });
type MentionTask = { kind: z.ZodLiteral<"task">; id: z.ZodString; title: z.ZodString };
const storedSubject: z.ZodDiscriminatedUnion<
  [z.ZodObject<MentionTask & { number: z.ZodNumber }>, typeof mentionDocument],
  "kind"
> = z.discriminatedUnion("kind", [
  mentionTask.extend({ number: z.number().int().positive() }),
  mentionDocument,
]);
const inboxSubject: z.ZodDiscriminatedUnion<
  [z.ZodObject<MentionTask & { key: z.ZodString }>, typeof mentionDocument],
  "kind"
> = z.discriminatedUnion("kind", [mentionTask.extend({ key: z.string().min(1) }), mentionDocument]);

/** The mention shown for one subject (ADR-0112). */
export const waitingMentionSchema: z.ZodObject<{
  subject: typeof storedSubject;
  commentId: z.ZodString;
  actorId: z.ZodString;
  via: z.ZodNullable<z.ZodString>;
  excerpt: z.ZodString;
  at: z.ZodNumber;
  since: z.ZodNumber;
}> = z.object({
  subject: storedSubject,
  commentId: z.string().min(1),
  actorId: accountIdSchema,
  /** The coding agent that wrote it for them. */
  via: z.string().nullable(),
  excerpt: z.string(),
  at: z.number().int(),
  /** Since when somebody waits on this subject. The comment may be a later one. */
  since: z.number().int(),
});
export type WaitingMention = z.infer<typeof waitingMentionSchema>;

/** Who waits for the person in one Workspace, whether or not it is open. */
export const workspaceInboxMentionSchema: z.ZodObject<{
  workspace: typeof workspaceInboxWorkspaceSchema;
  subject: typeof inboxSubject;
  commentId: z.ZodString;
  actorName: z.ZodNullable<z.ZodString>;
  via: z.ZodNullable<z.ZodString>;
  excerpt: z.ZodString;
  at: z.ZodNumber;
  since: z.ZodNumber;
}> = z.object({
  workspace: workspaceInboxWorkspaceSchema,
  subject: inboxSubject,
  commentId: z.string().min(1),
  /** Null once their Account is gone. */
  actorName: z.string().nullable(),
  via: z.string().nullable(),
  excerpt: z.string(),
  at: z.number().int(),
  since: z.number().int(),
});
export type WorkspaceInboxMention = z.infer<typeof workspaceInboxMentionSchema>;

type Assignment = {
  reason: z.ZodLiteral<"assignment">;
  commentId: z.ZodNull;
  excerpt: z.ZodLiteral<"">;
};
const assignment: Assignment = {
  reason: z.literal("assignment"),
  commentId: z.null(),
  excerpt: z.literal(""),
};
// Stored mentions predate the reason field. Only an assignment needs a new stored shape.
const storedAssignment: z.ZodObject<
  Omit<typeof waitingMentionSchema.shape, "commentId" | "excerpt" | "subject"> &
    Assignment & {
      subject: z.ZodObject<MentionTask & { number: z.ZodNumber }>;
    }
> = waitingMentionSchema.extend({
  ...assignment,
  subject: mentionTask.extend({ number: z.number().int().positive() }),
});
const storedReview: z.ZodObject<
  Omit<typeof storedAssignment.shape, "reason"> & { reason: z.ZodLiteral<"review"> }
> = storedAssignment.extend({ reason: z.literal("review") });
const storedWaiting: z.ZodUnion<
  [typeof waitingMentionSchema, typeof storedAssignment, typeof storedReview]
> = z.union([waitingMentionSchema, storedAssignment, storedReview]);
export type StoredWaiting = z.infer<typeof storedWaiting>;

/** A bounded copy of the person's waiting subjects in one Workspace (ADR-0125). */
export const waitingSummarySchema: z.ZodObject<{
  total: z.ZodNumber;
  items: z.ZodArray<typeof storedWaiting>;
}> = z.object({
  total: z.number().int().positive(),
  items: z.array(storedWaiting).min(1).max(50),
});
export type WaitingSummary = z.infer<typeof waitingSummarySchema>;

const inboxMention: z.ZodObject<
  typeof workspaceInboxMentionSchema.shape & { reason: z.ZodLiteral<"mention"> }
> = workspaceInboxMentionSchema.extend({ reason: z.literal("mention") });
const inboxAssignment: z.ZodObject<
  Omit<typeof workspaceInboxMentionSchema.shape, "commentId" | "excerpt" | "subject"> &
    Assignment & {
      subject: z.ZodObject<MentionTask & { key: z.ZodString }>;
    }
> = workspaceInboxMentionSchema.extend({
  ...assignment,
  subject: mentionTask.extend({ key: z.string().min(1) }),
});
const waitingItemSchema: z.ZodDiscriminatedUnion<
  [typeof inboxMention, typeof inboxAssignment],
  "reason"
> = z.discriminatedUnion("reason", [inboxMention, inboxAssignment]);

/** A result that waits for the decision of the person (ADR-0132). */
export const workspaceInboxReviewSchema: z.ZodObject<
  Omit<typeof inboxAssignment.shape, "reason"> & { reason: z.ZodLiteral<"review"> }
> = inboxAssignment.extend({ reason: z.literal("review") });
export type WorkspaceInboxReview = z.infer<typeof workspaceInboxReviewSchema>;
export type WorkspaceInboxWaitingItem = z.infer<typeof waitingItemSchema> | WorkspaceInboxReview;

export const workspaceInboxWaitingSchema: z.ZodObject<{
  workspace: typeof workspaceInboxWorkspaceSchema;
  total: z.ZodNumber;
  items: z.ZodArray<typeof waitingItemSchema>;
}> = z.object({
  workspace: workspaceInboxWorkspaceSchema,
  total: z.number().int().positive(),
  items: z.array(waitingItemSchema).min(1).max(50),
});

/** Everything that waits for the person in one Workspace, the longest wait first, up to 50 of `total`. */
export interface WorkspaceInboxWaiting {
  readonly workspace: WorkspaceInboxWorkspace;
  readonly total: number;
  readonly items: readonly WorkspaceInboxWaitingItem[];
}

export const workspaceInboxOutputSchema: z.ZodObject<{
  items: z.ZodArray<typeof workspaceInboxItemSchema>;
  notifications: z.ZodArray<typeof accountNotificationSchema>;
  waiting: z.ZodOptional<z.ZodArray<typeof workspaceInboxWaitingSchema>>;
  waitingMentions: z.ZodOptional<z.ZodArray<typeof workspaceInboxMentionSchema>>;
  waitingReviews: z.ZodOptional<z.ZodArray<typeof workspaceInboxReviewSchema>>;
}> = z.object({
  items: z.array(workspaceInboxItemSchema),
  notifications: z.array(accountNotificationSchema),
  /** Oldest first, including the total before the per-Workspace limit. Absent on older Services and while summaries rebuild. */
  waiting: z.array(workspaceInboxWaitingSchema).optional(),
  // A field of its own: installed clients refuse the whole Inbox for a `kind` that they do not know.
  /** The oldest mention per Workspace for clients that only show mentions. */
  waitingMentions: z.array(workspaceInboxMentionSchema).optional(),
  /** Reviews are not in `waiting`, for the same reason. The longest wait first. */
  waitingReviews: z.array(workspaceInboxReviewSchema).optional(),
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
