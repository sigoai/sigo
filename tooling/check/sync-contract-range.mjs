// The Workspace sync contract versions that a tree speaks and serves (ADR-0090), read from Git so
// that release checks can ask about production, a candidate and a Desktop tag alike.
import { git } from "./git.mjs";

const FILE = "contexts/workspaces/src/contract/sync-contract-version.ts";

/** @returns {{ oldest: number, version: number }} */
export function syncContractRangeAt(cwd, ref) {
  const source = git(cwd, ["show", `${ref}:${FILE}`]);
  const read = (name) => Number(new RegExp(`${name} = (\\d+);`, "u").exec(source)?.[1]);
  const version = read("WORKSPACE_SYNC_CONTRACT_VERSION");
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(`${FILE} does not state one Workspace sync contract version.`);
  }
  // Trees from before the range served their own version only.
  const oldest = source.includes("WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION")
    ? read("WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION")
    : version;
  if (!Number.isInteger(oldest) || oldest < 1 || oldest > version) {
    throw new Error(`${FILE} does not state a valid oldest served version.`);
  }
  return { oldest, version };
}

export const serves = ({ oldest, version }, client) => client >= oldest && client <= version;
