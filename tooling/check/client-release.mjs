import { git } from "./git.mjs";
import { syncContractRangeAt } from "./sync-contract-range.mjs";

export const clientBranch = "release/workspace-v5";

// A client release is a separate build of the clients against the live Service.
// Only an exact commit approved on main can use this path.
export function clientRelease(cwd, sha) {
  let approval;
  try {
    approval = git(cwd, ["show", "refs/remotes/origin/main:tooling/check/client-release.json"]);
  } catch {
    return undefined;
  }
  const { candidate, service } = JSON.parse(approval);
  if (candidate !== sha) return undefined;
  if (![candidate, service].every((value) => /^[0-9a-f]{40}$/u.test(value)))
    throw new Error("Expected exact client and Service commits");
  git(cwd, ["merge-base", "--is-ancestor", service, candidate]);
  const paths = [
    "apps/server/src",
    "apps/server/migrations",
    "apps/server/wrangler.jsonc",
    "apps/relay",
    "contexts/workspaces",
    "contexts/comments",
    "contexts/documents",
    "contexts/tasks",
    "packages/collab",
    "packages/sync-client",
    "packages/sync-store",
  ];
  git(cwd, ["diff", "--exit-code", service, candidate, "--", ...paths]);
  if (syncContractRangeAt(cwd, service).version !== syncContractRangeAt(cwd, candidate).version)
    throw new Error("The client release must speak the exact live Workspace contract");
  return { service, branch: clientBranch };
}
