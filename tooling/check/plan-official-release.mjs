import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { git } from "./git.mjs";

const shaPattern = /^[0-9a-f]{40}$/u;

function requireAncestor(cwd, ancestor, descendant, message) {
  try {
    git(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
  } catch (error) {
    throw new Error(message, { cause: error });
  }
}

export function planRelease(cwd, sha, snapshot, options = {}) {
  const rebaselineFrom = options.rebaselineFrom ?? "";
  if (
    !shaPattern.test(sha) ||
    !snapshot ||
    !["verified", "reconcile", "empty"].includes(snapshot.status)
  ) {
    throw new Error("Expected an exact candidate SHA and a production snapshot");
  }
  if (snapshot.status === "empty" ? snapshot.sha !== null : !shaPattern.test(snapshot.sha)) {
    throw new Error("The production snapshot has an invalid SHA");
  }
  if (rebaselineFrom !== "" && !shaPattern.test(rebaselineFrom)) {
    throw new Error("The rebaseline SHA must be a 40-character commit SHA");
  }
  const candidate = sha;
  const baseline = snapshot;
  requireAncestor(cwd, candidate, "refs/remotes/origin/main", "The candidate is not on main");
  if (rebaselineFrom !== "") {
    if (baseline.sha !== rebaselineFrom) {
      throw new Error("The rebaseline SHA does not match the active production SHA");
    }
  } else if (baseline.sha) {
    requireAncestor(
      cwd,
      baseline.sha,
      candidate,
      "The active production SHA is not an ancestor of the candidate",
    );
  }

  return { candidate, baseline };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const snapshot = JSON.parse(process.env.RELEASE_BASELINE ?? "null");
  const plan = planRelease(process.cwd(), process.env.RELEASE_SHA, snapshot, {
    rebaselineFrom: process.env.RELEASE_REBASELINE_FROM ?? "",
  });
  console.log(JSON.stringify(plan, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `plan=${JSON.stringify(plan)}\n`);
  }
}
