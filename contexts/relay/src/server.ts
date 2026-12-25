export type { RelayDatabase } from "./infrastructure/environment-places.ts";
export {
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
  rotateEnvironmentChannelKey,
  MAX_ENVIRONMENTS,
  type AccountEnvironment,
  type LinkResult,
} from "./infrastructure/environment-links.ts";
export { renameEnvironment, shownName } from "./infrastructure/environment-names.ts";
export {
  verifyHostDaemonChallenge,
  verifyEnvironmentLinkProof,
  verifyEnvironmentRequest,
} from "./infrastructure/link-proof.ts";
export { readComputerUpdateBy } from "./infrastructure/computer-update-by.ts";
export { readEnvironmentQuota } from "./infrastructure/quota.ts";
