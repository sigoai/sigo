import { z } from "zod";

import {
  accountIdSchema,
  workspaceIdSchema,
  workspaceMemberViaSchema,
  workspaceRoleSchema,
  assignableWorkspaceRoleSchema,
} from "./foundation.ts";

// Workspace membership: the member list the Owner and Members share, the membership history, impact
// counts before a removal or demotion, and the member write inputs.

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
