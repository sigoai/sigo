export * from "./client/stream-recovery.ts";
export { createEnvironmentSnapshotLoader } from "./client/projection-snapshot.ts";
export {
  createEnvironmentProjectionStore,
  EnvironmentProjectionStore,
  INITIAL_ENVIRONMENT_PROJECTION,
  type EnvironmentApproval,
  type EnvironmentProjectionStatus,
  type EnvironmentProjectionStoreOptions,
  type EnvironmentProjectionStoreState,
  type EnvironmentRefusal,
  type ProjectionFailure,
  type ProjectionTransport,
  type StreamCoordinatorPort,
} from "./client/projection-store.ts";
export {
  createProjectionRegistry,
  type ProjectionRegistry,
  type ProjectionRegistryAccess,
  type ProjectionRegistryHooks,
  type ProjectionRegistryOptions,
} from "./client/projection-registry.ts";
export { terminalStoreKey, type SpaceTabDescriptor } from "./client/projection-index.ts";
export {
  AccountInboxStore,
  EMPTY_INBOX_PROJECTION,
  InboxProjectionStore,
  type AccountComputer,
  type ComputerInbox,
  type InboxProjection,
  type InboxSnapshotCache,
} from "./client/inbox-projection.ts";
export {
  EnvironmentHelloRefused,
  EnvironmentUpdateRequired,
  acceptEnvironmentHello,
  assertEnvironmentCurrent,
  environmentProtocolSession,
  readEnvironmentHello,
  requestEnvironmentHello,
  type EnvironmentProtocolSession,
} from "./client/protocol-session.ts";
export {
  getAccountLinkStatus,
  getCoreLog,
  getCoreState,
  getHostDaemonStatus,
  getLocalEnvironment,
  linkAccount,
  reportCorePower,
  selectCore,
} from "./client/core-management.ts";
export { readEnvironmentDirectory } from "./client/directory.ts";
export { environmentTopic, type EnvironmentSnapshotEvent } from "./client/environment-topic.ts";
export {
  confirmTrustedDevice,
  decideDeviceApproval,
  listTrustedDevices,
  logOutDevice,
  revokeTrustedDevice,
  setAccessPolicy,
} from "./client/device-access.ts";
export {
  endDeviceTrust,
  endTrustOnComputers,
  type SignOutComputer,
} from "./client/sign-out-devices.ts";
export {
  applyOwnerAccessAction,
  cancelAddDeviceCode,
  getAddDeviceCodeStatus,
  issueAddDeviceCode,
  listOwnerDevices,
} from "./client/owner-access.ts";

export {
  followComputerUpdate,
  requestComputerUpdate,
  type ComputerUpdateProgress,
} from "./client/computer-update.ts";
