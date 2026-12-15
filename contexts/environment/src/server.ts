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
  isCoreFailure,
  isWriteOutcomeUnknown,
} from "./infrastructure/core-port-types.ts";
export type {
  ActiveCoreStream,
  CellPixels,
  CoreAttachedInstance,
  CoreDocumentReply,
  CoreDocuments,
  CoreFileReadRequest,
  CoreFileReadResult,
  CoreGrid,
  CoreInterruptOutcome,
  CoreMachineExecRequest,
  CoreMachineExecResult,
  CoreMachineTarget,
  CoreObservationRoute,
  CoreObserveEvent,
  CoreObserveOptions,
  CoreRawTerminal,
  CoreRunRequest,
  CoreSession,
  CoreSessions,
  DocInvalidatedEvent,
  EnvironmentDeltaOrigin,
  EnvironmentProjection,
  EnvironmentTerminalDelta,
  SendViewerCommand,
  TerminalSizeChange,
  ViewerCommand,
  ViewerDisplay,
} from "./infrastructure/core-port-types.ts";
export { runRelayConnector, type RelayConnectorOptions } from "./infrastructure/relay-connector.ts";
export {
  readEnvironmentChannelKeys,
  type EnvironmentChannelKey,
} from "./infrastructure/relay-channel-keys.ts";
export { loadRelayIdentity } from "./infrastructure/relay-identity.ts";
export { scanLocalCoreSockets } from "./infrastructure/local-core-sockets.ts";
export type { CoreCandidate, CoreReport, CoreSource } from "./contract.ts";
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
