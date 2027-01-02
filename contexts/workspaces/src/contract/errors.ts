import type { ErrorMapItem, Schema } from "@orpc/contract";

import { workspaceAddressSuggestionSchema } from "./workspace-address.ts";
import { workspaceSchema } from "./workspace.ts";

// Typed Workspace errors shared by the contract, the router, and clients that map error codes to copy.

/**
 * Typed Workspace errors. `NOT_FOUND` covers non-members, deleted Workspaces, and unknown ids alike so existence is never disclosed.
 * `VERSION_CONFLICT` carries the latest Workspace as `data` so the client can show it instead of overwriting it.
 * `RESTORE_EXPIRED` answers a restore after the restore window, until the purge removes the Workspace (then `NOT_FOUND`).
 * `GUEST_READ_ONLY` answers any write a Guest attempts: Guests view, comment, and review, but never change a Workspace.
 */
export const WORKSPACE_ERROR_CODES = {
  notFound: "NOT_FOUND",
  memberPaused: "MEMBER_PAUSED",
  addressTaken: "WORKSPACE_ADDRESS_TAKEN",
  keyTaken: "WORKSPACE_KEY_TAKEN",
  limitReached: "WORKSPACE_LIMIT_REACHED",
  memberLimitReached: "WORKSPACE_MEMBER_LIMIT_REACHED",
  joinLimitReached: "JOIN_LIMIT_REACHED",
  larkVerificationRequired: "LARK_VERIFICATION_REQUIRED",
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
  MEMBER_PAUSED: ErrorMapItem<Schema<unknown, unknown>>;
  NOT_FOUND: ErrorMapItem<Schema<unknown, unknown>>;
  WORKSPACE_ADDRESS_TAKEN: ErrorMapItem<typeof workspaceAddressSuggestionSchema>;
  WORKSPACE_KEY_TAKEN: ErrorMapItem<Schema<unknown, unknown>>;
  WORKSPACE_LIMIT_REACHED: ErrorMapItem<Schema<unknown, unknown>>;
  WORKSPACE_MEMBER_LIMIT_REACHED: ErrorMapItem<Schema<unknown, unknown>>;
  JOIN_LIMIT_REACHED: ErrorMapItem<Schema<unknown, unknown>>;
  LARK_VERIFICATION_REQUIRED: ErrorMapItem<Schema<unknown, unknown>>;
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

export const workspaceErrors: WorkspaceErrorMap = {
  NOT_FOUND: { status: 404, message: "Workspace not found" },
  MEMBER_PAUSED: { status: 404, message: "Workspace access paused." },
  WORKSPACE_ADDRESS_TAKEN: {
    status: 409,
    message: "Workspace URL is taken",
    data: workspaceAddressSuggestionSchema,
  },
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
  LARK_VERIFICATION_REQUIRED: {
    status: 403,
    message: "Continue with Lark to verify your company before joining.",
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
