// Atomic D1 reads and writes for Workspace ownership transfers (ADR-0046, ADR-0052, SIGO-591).
// At most one pending transfer may exist per Workspace (partial unique index). Accepting runs in one `db.batch([...])`
// that claims the pending row, writes the `transferred` event and `transfer_accepted` notification, demotes the old
// Owner to Member, promotes the recipient to Owner, updates `workspaces.owner_account_id` without bumping `version`, and
// transfers non-conflicting key aliases.
//
// Split by responsibility: result shapes (transfer-types.ts), shared lookups (transfer-shared.ts), the Owner's
// offer (transfer-offer-store.ts), and the recipient's response (transfer-response-store.ts).

export type {
  AcceptWorkspaceTransferResult,
  CancelWorkspaceTransferResult,
  CreateWorkspaceTransferResult,
  DeclineWorkspaceTransferResult,
  GetWorkspaceTransferResult,
  SendWorkspaceTransferPush,
  TransferStoreDeps,
  TransferStoreRefusal,
  WorkspaceTransferPushInput,
} from "./transfer-types.ts";
export {
  cancelWorkspaceTransfer,
  createWorkspaceTransfer,
  getPendingWorkspaceTransfer,
} from "./transfer-offer-store.ts";
export { acceptWorkspaceTransfer, declineWorkspaceTransfer } from "./transfer-response-store.ts";
