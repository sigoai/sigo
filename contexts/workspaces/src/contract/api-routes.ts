import { oc } from "@orpc/contract";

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
import type { WorkspacesContract } from "./api-contract.ts";
import { workspaceErrors } from "./errors.ts";
import {
  markNotificationReadInputSchema,
  markNotificationReadOutputSchema,
  workspaceInboxOutputSchema,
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
import { larkContract } from "./lark-api.ts";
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
  acceptWorkspaceTransferOutputSchema,
  cancelWorkspaceTransferInputSchema,
  cancelWorkspaceTransferOutputSchema,
  createWorkspaceTransferInputSchema,
  declineWorkspaceTransferOutputSchema,
  getWorkspaceTransferInputSchema,
  nullableWorkspaceOwnershipTransferSchema,
  respondWorkspaceTransferInputSchema,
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

// REST bindings for the Workspace contract (ADR-0044, ADR-0045): method, path, input, and output for
// every route the API Worker mounts under `/v1`.

const base = oc.errors(workspaceErrors);

/** The Workspace oRPC contract; the server implements it and clients derive typed calls and React Query options from it. */
export const workspacesContract: WorkspacesContract = {
  lark: larkContract,
  address: base
    .route({ method: "GET", path: "/workspaces/address" })
    .input(addressInputSchema)
    .output(addressAvailabilitySchema),
  resolveAddress: base
    .route({ method: "GET", path: "/workspaces/resolve-address" })
    .input(resolveAddressInputSchema)
    .output(resolvedAddressSchema),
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
