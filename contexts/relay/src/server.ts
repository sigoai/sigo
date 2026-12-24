export type { RelayDatabase } from "./infrastructure/environment-places.ts";
export {
  environmentDisplayName,
  findDuplicateOf,
  linkComputer,
  reportEnvironmentOrigin,
  type RelayLinkControl,
} from "./infrastructure/environment-replacement.ts";
export {
  beginEnvironmentUnlink,
  finishEnvironmentUnlink,
  unlinkAccountEnvironments,
} from "./infrastructure/environment-unlinks.ts";
export {
  findEnvironmentLink,
  findEnvironmentLinkState,
  isEnvironmentLinked,
  linkEnvironment,
  listAccountEnvironments,
  listEnvironmentLinks,
  recordEnvironmentOrigin,
  renameEnvironment,
  rotateEnvironmentChannelKey,
  MAX_ENVIRONMENTS,
  type AccountEnvironment,
  type LinkResult,
} from "./infrastructure/environment-links.ts";
export {
  verifyHostDaemonChallenge,
  verifyEnvironmentLinkProof,
  verifyEnvironmentRequest,
} from "./infrastructure/link-proof.ts";
export { readEnvironmentQuota } from "./infrastructure/quota.ts";
