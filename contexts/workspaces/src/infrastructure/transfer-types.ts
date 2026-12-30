import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import type { Workspace, WorkspaceOwnershipTransfer } from "../contract.ts";
import type { MemberProfiles } from "./member-store.ts";

// Result and dependency shapes for ownership transfer reads and writes.

export interface WorkspaceTransferPushInput {
  readonly recipientAccountId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly fromName: string;
  readonly transferId: string;
}

export type SendWorkspaceTransferPush = (input: WorkspaceTransferPushInput) => Promise<void>;

export interface TransferStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: WorkspaceEntitlement;
}

export type TransferStoreRefusal = {
  readonly ok: false;
  readonly reason:
    | "not_found"
    | "owner_only"
    | "guest_read_only"
    | "invalid_transfer_target"
    | "transfer_already_pending"
    | "transfer_not_pending"
    | "limit_reached"
    | "key_taken"
    | "account_deleting";
};

export type GetWorkspaceTransferResult =
  | { readonly ok: true; readonly transfer: WorkspaceOwnershipTransfer | null }
  | TransferStoreRefusal;

export type CreateWorkspaceTransferResult =
  | { readonly ok: true; readonly transfer: WorkspaceOwnershipTransfer }
  | TransferStoreRefusal;

export type CancelWorkspaceTransferResult =
  | { readonly ok: true; readonly canceled: boolean }
  | TransferStoreRefusal;

export type AcceptWorkspaceTransferResult =
  | { readonly ok: true; readonly workspace: Workspace }
  | TransferStoreRefusal;

export type DeclineWorkspaceTransferResult = { readonly ok: true } | TransferStoreRefusal;
