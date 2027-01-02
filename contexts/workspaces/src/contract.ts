// Workspace API contract (ADR-0044, ADR-0045): Zod wire schemas, typed errors, REST routes, and pure helpers.
// Routes are relative to the `/v1` prefix the API Worker mounts; React-free and safe for client import.
//
// Split by responsibility under `contract/`: shared primitives (foundation.ts), Workspace identity
// (workspace.ts), membership (members.ts), invitations (invitations.ts), Invite links
// (invite-links.ts), Access requests (access-requests.ts), Inbox and notifications (inbox.ts),
// Ownership transfer (transfer.ts), typed errors (errors.ts), and the oRPC procedure shape and REST
// bindings (api-contract.ts, api-routes.ts).

export * from "./contract/access-requests.ts";
export * from "./contract/workspace-address.ts";
export * from "./contract/api-contract.ts";
export * from "./contract/api-routes.ts";
export { WORKSPACE_ERROR_CODES, type WorkspaceErrorMap } from "./contract/errors.ts";
export * from "./contract/foundation.ts";
export * from "./contract/inbox.ts";
export * from "./contract/inbox-waiting.ts";
export * from "./contract/invitations.ts";
export * from "./contract/invite-links.ts";
export * from "./contract/members.ts";
export * from "./contract/transfer.ts";
export * from "./contract/workspace.ts";

export {
  WORKSPACE_COLORS,
  workspaceColorSchema,
  type WorkspaceColor,
} from "./domain/workspace-color.ts";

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
  readOfferedSyncProtocol,
  readServedSyncContractVersion,
  readWorkspaceSyncRoute,
  WORKSPACE_CHANGE_LOG_RETENTION_MS,
  WORKSPACE_MUTATION_RETENTION_MS,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_ERROR_CODES,
  WORKSPACE_SYNC_MISMATCH_CLOSE_CODE,
  WORKSPACE_SYNC_MISMATCH_REASON,
  WORKSPACE_SYNC_PROTOCOL,
  workspaceSyncProtocol,
  workspaceChangeOpSchema,
  workspaceChangeRecordSchema,
  workspaceMutateInputSchema,
  workspaceMutateOutputSchema,
  workspacePullInputSchema,
  workspacePullOutputSchema,
  workspaceQueryInputSchema,
  workspaceQueryOutputSchema,
  workspaceSnapshotCollectionSchema,
  workspaceSyncContract,
  workspaceSyncEventSchema,
  workspaceSyncInputSchema,
  workspaceSyncPath,
  workspaceSyncRpcBasePath,
  workspaceUpgradeRequiredSchema,
  type WorkspaceChangeOp,
  type WorkspaceChangeRecord,
  type WorkspaceMutateInput,
  type WorkspaceMutateOutput,
  type WorkspacePullInput,
  type WorkspacePullOutput,
  type WorkspaceQueryInput,
  type WorkspaceQueryOutput,
  type WorkspaceSnapshotCollection,
  type WorkspaceSyncContract,
  type WorkspaceSyncErrorCode,
  type WorkspaceSyncErrorMap,
  type WorkspaceSyncEvent,
  type WorkspaceSyncInput,
  type WorkspaceSyncRouteMatch,
  type WorkspaceUpgradeRequired,
} from "./sync-contract.ts";

export {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  PROJECT_STATUS_LABELS,
  UPDATE_PROJECT_MUTATION,
  applyProjectOverlay,
  canManageProject,
  canRestoreProject,
  canonicalProjectRepositorySchema,
  canonicalWorkspaceProjectSchema,
  createProjectInputSchema,
  deletedProjectMessage,
  createWorkspaceProject,
  matchingWorkspaceProjects,
  projectEventSchema,
  projectGoalError,
  pinnedProjectSchema,
  type PinnedProject,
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

export { projectGoalSentences } from "./domain/project-goal-sentences.ts";
export {
  ADD_OUTCOME_MUTATION,
  UPDATE_OUTCOME_MUTATION,
  MOVE_OUTCOME_MUTATION,
  DELETE_OUTCOME_MUTATION,
  MARK_MET_MUTATION,
  REOPEN_OUTCOME_MUTATION,
  PROJECT_OUTCOMES_COLLECTION,
  addOutcomeInputSchema,
  updateOutcomeInputSchema,
  moveOutcomeInputSchema,
  outcomeIdentitySchema,
  outcomeResultSchema,
  projectOutcomeSchema,
  type ProjectOutcome,
  type OutcomePosition,
} from "./project-outcome-contract.ts";
export {
  ADD_EVIDENCE_MUTATION,
  REMOVE_EVIDENCE_MUTATION,
  PROJECT_EVIDENCE_COLLECTION,
  addEvidenceInputSchema,
  evidenceIdentitySchema,
  evidenceResultSchema,
  projectEvidenceSchema,
  projectEvidenceEventSchema,
  type AddEvidenceInput,
  type ProjectEvidence,
} from "./project-evidence-contract.ts";

export {
  ADD_DECISION_MUTATION,
  UPDATE_DECISION_MUTATION,
  TAKE_BACK_DECISION_MUTATION,
  RESTORE_DECISION_MUTATION,
  PROJECT_DECISIONS_COLLECTION,
  decisionIdentitySchema,
  decisionInputSchema,
  decisionResultSchema,
  projectDecisionSchema,
  type ProjectDecision,
} from "./project-decision-contract.ts";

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
  OPEN_PROJECT_COMMAND,
  OPEN_WORKSPACE_COMMAND,
  projectPaletteItems,
  workspacePaletteItems,
  type WorkspacePaletteEntry,
} from "./palette-items.ts";

export {
  allocateManualOrderKeys,
  generateManualOrderKey,
  generateSortKeyBetween,
  generateTrailingSortKey,
} from "./contract/sort-key.ts";

export {
  WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION,
  WORKSPACE_SYNC_CONTRACT_VERSION,
} from "./contract/sync-contract-version.ts";
export type {
  WorkspaceMutationMinimumRole,
  WorkspaceSyncContractPart,
  WorkspaceSyncMutationContract,
} from "./contract/sync-contract-part.ts";
export {
  PINNED_PROJECTS_QUERY,
  PROJECT_PINS_COLLECTION,
  PROJECT_PINS_PATH,
  SET_PROJECT_PIN_MUTATION,
  accountPinnedProjectsSchema,
  pinnedProjectsSchema,
  projectPinSchema,
  setProjectPinInputSchema,
  setProjectPinResultSchema,
  type ProjectPin,
} from "./project-pin-contract.ts";
export { PROJECTS_SYNC_CONTRACT } from "./project-sync-contract.ts";
export * from "./contract/recovery.ts";

export * from "./contract/lark-changes.ts";
export * from "./contract/lark-access.ts";
export type { LarkReview, LarkSettings } from "./contract/lark-api.ts";
