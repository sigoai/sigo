export {
  environmentName,
  loadEnvironmentId,
  resetEnvironmentStateCache,
} from "./infrastructure/environment-identity.ts";
export {
  CoreIdentityChangedError,
  CoreInputUnavailable,
  CoreProtocolError,
  CoreRpcError,
  CoreSessionError,
  CoreSessions,
  isCoreFailure,
  isWriteOutcomeUnknown,
} from "./infrastructure/core-sessions.ts";
export type {
  CoreDocuments,
  CoreFileReadRequest,
  CoreFileReadResult,
  CoreGrid,
  CoreMachineExecRequest,
  CoreMachineExecResult,
  CoreMachineTarget,
  CoreObservationRoute,
  CoreObserveOptions,
  CoreRunRequest,
  CoreSession,
  CoreSessionsOptions,
} from "./infrastructure/core-sessions.ts";
export {
  LocalCoreSessionManager,
  type CoreIdentityChangedEvent,
  type LocalCoreManagerOptions,
  type LocalCoreSessionOpenedEvent,
  type LocalCoreStatusChangedEvent,
  type ManagedDirectorySnapshot,
} from "./infrastructure/local-core-manager.ts";
export {
  EnvironmentProjection,
  type CoreRawTerminal,
  type DocInvalidatedEvent,
  type EnvironmentDeltaOrigin,
  type EnvironmentProjectionOptions,
  type EnvironmentProjectionSnapshot,
  type EnvironmentTerminalDelta,
  type HostSyncTriggerEvent,
  type TerminalSizeChange,
  type ProjectedLocalCoreView,
  type ProjectedTerminalCandidate,
  type UpdateMachinesOptions,
} from "./infrastructure/environment-projection.ts";
export {
  DEFAULT_MACHINE_RECHECK_MS,
  MachineTargetProjection,
  type MachineIdentityMismatchEvent,
  type MachineSyncReason,
  type MachineTargetProjectionOptions,
} from "./infrastructure/machine-target-projection.ts";
export { runRelayConnector, type RelayConnectorOptions } from "./infrastructure/relay-connector.ts";
export {
  bridgeStreamTunnel,
  localStreamUrl,
  type StreamBridgeOptions,
} from "./infrastructure/relay-stream-bridge.ts";
export {
  readEnvironmentChannelKeys,
  type EnvironmentChannelKey,
} from "./infrastructure/relay-channel-keys.ts";
export { loadRelayIdentity } from "./infrastructure/relay-identity.ts";
export { scanLocalCoreSockets } from "./infrastructure/local-core-sockets.ts";
export {
  coreSocketPathSchema,
  coreSocketSource,
  listCoreCandidates,
  loadCoreSelection,
  reportCores,
  resolveCoreSource,
  saveCoreSelection,
} from "./infrastructure/core-source.ts";
export type { CoreCandidate, CoreReport, CoreSource } from "./contract.ts";
export { CoreChoice, type CoreChoiceOptions } from "./infrastructure/core-choice.ts";
export { CoreLog, type CoreLogRecordInput } from "./infrastructure/core-log.ts";
export {
  linkEnvironmentToAccount,
  loginEnvironment,
  loginEnvironmentWithToken,
  LoginServiceError,
  unlinkEnvironmentFromAccount,
  unlinkEnvironmentWithToken,
  type LinkedAccount,
  type LinkOptions,
  type LinkOutcome,
  type LoginOutcome,
  type TokenLoginOptions,
  type TokenLoginOutcome,
  type TokenUnlinkOptions,
  type TokenUnlinkOutcome,
  type UnlinkOutcome,
} from "./infrastructure/account-login.ts";
export {
  checkAccountLink,
  loadAccountLink,
  markAccountLinkUnlinked,
  readAccountLinkSnapshot,
  readAccountLinkStatus,
  withAccountLinkMutation,
  type AccountLink,
  type AccountLinkState,
} from "./infrastructure/account-link.ts";
export {
  buildHardenedReadOnlyGitArgs,
  createReadOnlyGitRunner,
  GIT_HARDENING,
  GIT_HARDENING_ENV,
  gitEnvironment,
  READ_ONLY_GIT_SUBCOMMANDS,
  type HardenedGitArgsResult,
  type ReadOnlyGitResult,
  type ReadOnlyGitRunOptions,
  type ReadOnlyGitRunner,
  type ReadOnlyGitRunnerOptions,
} from "./infrastructure/git.ts";
export {
  parseWorktreeList,
  RepositoryProjector,
  type RepositoryProjectorOptions,
} from "./infrastructure/repository-projection.ts";
export type { WorktreeCatalogTarget } from "./infrastructure/worktree-catalog.ts";
export { RemoteRepositoryProjector } from "./infrastructure/remote-repository-projection.ts";
export {
  worktreeTarget,
  type NewWorktreeRequest,
  type WorktreeRejection,
} from "./infrastructure/worktree-add.ts";
export type { RepositoryProjection, RepositoryWorktree } from "./contract.ts";

export { openCoreFileTransfer, putMachineTerminalFile, type CoreFileTransfer } from "@sigo/hc-rpc";
