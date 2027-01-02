import type { ContractProcedure, Meta, Schema } from "@orpc/contract";

import {
  approveAccessRequestInputSchema,
  approveAccessRequestOutputSchema,
  accessRequestStatusInputSchema,
  accessRequestStatusOutputSchema,
  createAccessRequestInputSchema,
  createAccessRequestOutputSchema,
  declineAccessRequestInputSchema,
  declineAccessRequestOutputSchema,
  listAccessRequestsInputSchema,
  withdrawAccessRequestInputSchema,
  withdrawAccessRequestOutputSchema,
  workspaceAccessRequestListSchema,
} from "./access-requests.ts";
import type { WorkspaceErrorMap } from "./errors.ts";
import {
  workspaceInboxOutputSchema,
  markNotificationReadInputSchema,
  markNotificationReadOutputSchema,
} from "./inbox.ts";
import {
  acceptInvitationOutputSchema,
  checkInvitationsInputSchema,
  checkInvitationsOutputSchema,
  createInvitationsInputSchema,
  createInvitationsOutputSchema,
  declineInvitationOutputSchema,
  invitationActionInputSchema,
  listInvitationsInputSchema,
  previewInvitationInputSchema,
  previewInvitationOutputSchema,
  respondInvitationInputSchema,
  revokeInvitationOutputSchema,
  workspaceInvitationListSchema,
  workspaceInvitationSchema,
} from "./invitations.ts";
import {
  getWorkspaceInviteLinkInputSchema,
  joinInviteLinkInputSchema,
  joinInviteLinkOutputSchema,
  previewInviteLinkInputSchema,
  previewInviteLinkOutputSchema,
  resetWorkspaceInviteLinkInputSchema,
  setWorkspaceInviteLinkInputSchema,
  workspaceInviteLinkSchema,
} from "./invite-links.ts";
import type { LarkContract } from "./lark-api.ts";
import {
  leaveWorkspaceInputSchema,
  leaveWorkspaceOutputSchema,
  listWorkspaceMemberEventsInputSchema,
  listWorkspaceMembersInputSchema,
  removeWorkspaceMemberInputSchema,
  removeWorkspaceMemberOutputSchema,
  setWorkspaceMemberRoleInputSchema,
  workspaceCollaboratorListSchema,
  workspaceMemberEventListSchema,
  workspaceMemberImpactInputSchema,
  workspaceMemberImpactSchema,
  workspaceMemberListSchema,
  workspaceMemberSchema,
} from "./members.ts";
import {
  cancelWorkspaceTransferInputSchema,
  cancelWorkspaceTransferOutputSchema,
  createWorkspaceTransferInputSchema,
  getWorkspaceTransferInputSchema,
  nullableWorkspaceOwnershipTransferSchema,
  respondWorkspaceTransferInputSchema,
  acceptWorkspaceTransferOutputSchema,
  declineWorkspaceTransferOutputSchema,
  workspaceOwnershipTransferSchema,
} from "./transfer.ts";
import {
  addressAvailabilitySchema,
  addressInputSchema,
  resolvedAddressSchema,
  resolveAddressInputSchema,
  createWorkspaceInputSchema,
  deleteWorkspaceInputSchema,
  deletedWorkspaceListSchema,
  deletedWorkspaceSchema,
  getWorkspaceInputSchema,
  restoreWorkspaceInputSchema,
  updateWorkspaceInputSchema,
  workspaceListSchema,
  workspaceSchema,
} from "./workspace.ts";

// The typed shape clients derive from: one contract procedure per Workspace route, all sharing the
// Workspace error map.

export type WorkspacesContract = {
  lark: LarkContract;
  address: ContractProcedure<
    typeof addressInputSchema,
    typeof addressAvailabilitySchema,
    WorkspaceErrorMap,
    Meta
  >;
  resolveAddress: ContractProcedure<
    typeof resolveAddressInputSchema,
    typeof resolvedAddressSchema,
    WorkspaceErrorMap,
    Meta
  >;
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
