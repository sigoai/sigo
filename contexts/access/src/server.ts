export {
  Access,
  DeviceTrustRevoked,
  MIN_DEVICE_PREFIX,
  type AccessOptions,
  type ChannelGrantProof,
  type ChannelGrantOutcome,
  type AccessSessionBinding,
  type LocalApprovalMatch,
  type LinkedAccount,
  type LocalDeviceMatch,
  type NewDevice,
} from "./application/access.ts";
export {
  checkAccessStorage,
  readTrustedDeviceCount,
  type RevocationCascade,
} from "./infrastructure/access-database.ts";
export { ServiceDiscovery, ServiceUnavailable } from "./infrastructure/service-discovery.ts";
export {
  issueLocalOwnerToken,
  LOCAL_CREDENTIAL_FILE,
  LOCAL_OWNER_KEY_FILE,
  LOCAL_TOKEN_TTL_MS,
  LocalOwnerAuth,
  loadOrCreateLocalOwnerSecret,
  localOwnerCookieName,
  localWorkbenchUrl,
  readLocalCredential,
  rotateLocalOwnerSecret,
  type LocalCredential,
} from "./infrastructure/local-owner.ts";
export { AccessSessionView } from "./infrastructure/session-view.ts";
export { identifyChannelDevice } from "./domain/device-proof.ts";
