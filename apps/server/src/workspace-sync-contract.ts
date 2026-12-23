import { DOCUMENTS_SYNC_CONTRACT } from "@sigo/documents/contract";
import { EXPLAINER_SHARE_COLLECTION, explainerShareReplicaSchema } from "@sigo/explainers/contract";
import { TASKS_SYNC_CONTRACT } from "@sigo/tasks/contract";
import { PROJECTS_SYNC_CONTRACT, type WorkspaceSyncContractPart } from "@sigo/workspaces/contract";

/** Explainer rows projected into a Workspace. They have no sync mutations. */
export const EXPLAINER_SHARES_SYNC_CONTRACT: WorkspaceSyncContractPart = {
  collections: { [EXPLAINER_SHARE_COLLECTION]: explainerShareReplicaSchema },
  mutations: {},
};

/**
 * Everything `WorkspaceStore` syncs (ADR-0090). `pnpm check:sync-contract` exports these shapes to
 * `contexts/workspaces/sync-contract/v<N>.json`.
 */
export const WORKSPACE_SYNC_CONTRACT_PARTS: readonly WorkspaceSyncContractPart[] = [
  TASKS_SYNC_CONTRACT,
  DOCUMENTS_SYNC_CONTRACT,
  PROJECTS_SYNC_CONTRACT,
  EXPLAINER_SHARES_SYNC_CONTRACT,
];
