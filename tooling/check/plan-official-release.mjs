import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { clientRelease } from "./client-release.mjs";
import { git } from "./git.mjs";

const shaPattern = /^[0-9a-f]{40}$/u;
const MIGRATIONS = "apps/server/migrations";

function requireAncestor(cwd, ancestor, descendant, message) {
  try {
    git(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
  } catch (error) {
    throw new Error(message, { cause: error });
  }
}

export function planRelease(cwd, sha, units, snapshot, options = {}) {
  const rebaselineFrom = options.rebaselineFrom ?? "";
  const skipWorkspaceDrillsFor = options.skipWorkspaceDrillsFor ?? "";
  const acceptMissingCoverageFor = options.acceptMissingCoverageFor ?? "";
  if (
    !shaPattern.test(sha) ||
    !Array.isArray(units) ||
    units.length === 0 ||
    !units.every((unit) => unit === "service" || unit === "web") ||
    !snapshot ||
    !["verified", "reconcile", "empty"].includes(snapshot.status)
  ) {
    throw new Error("Expected an exact candidate SHA, release units and a production snapshot");
  }
  const { shas } = snapshot;
  if (
    snapshot.status === "empty"
      ? shas !== null
      : !shaPattern.test(shas?.service) || !shaPattern.test(shas?.web)
  ) {
    throw new Error("The production snapshot has an invalid SHA");
  }
  if (rebaselineFrom !== "" && !shaPattern.test(rebaselineFrom)) {
    throw new Error("The rebaseline SHA must be a 40-character commit SHA");
  }
  const candidate = sha;
  if (skipWorkspaceDrillsFor && skipWorkspaceDrillsFor !== candidate) {
    throw new Error("The Workspace drill exception must match the full release candidate SHA");
  }
  if (acceptMissingCoverageFor && acceptMissingCoverageFor !== candidate) {
    throw new Error("The backup coverage exception must match the full release candidate SHA");
  }
  if (acceptMissingCoverageFor && (!units.includes("service") || !shas)) {
    throw new Error("The backup coverage exception is for a new version of a live Service");
  }
  const baseline = snapshot;
  const client = clientRelease(cwd, candidate);
  if (client) {
    if (units.length !== 1 || units[0] !== "web" || client.service !== shas?.service)
      throw new Error("A client release can only publish Web against its approved Service");
    requireAncestor(
      cwd,
      candidate,
      "refs/remotes/origin/" + client.branch,
      "Missing client release",
    );
  } else {
    requireAncestor(cwd, candidate, "refs/remotes/origin/main", "The candidate is not on main");
  }
  const active = new Set(shas ? units.map((unit) => shas[unit]) : []);
  if (rebaselineFrom !== "" && !active.delete(rebaselineFrom)) {
    throw new Error("The rebaseline SHA does not match the active production SHA");
  }
  for (const live of active) {
    requireAncestor(
      cwd,
      live,
      candidate,
      "The active production SHA is not an ancestor of the candidate",
    );
  }

  // The exception repairs backups. A migration cannot be undone, so it waits until a backup exists.
  if (
    acceptMissingCoverageFor &&
    git(cwd, ["diff", "--name-only", shas.service, candidate, "--", MIGRATIONS])
  ) {
    throw new Error("A release without backup coverage cannot bring D1 migrations");
  }

  return {
    candidate,
    units,
    baseline,
    ...(skipWorkspaceDrillsFor && { skipWorkspaceDrillsFor }),
    ...(acceptMissingCoverageFor && { acceptMissingCoverageFor }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const snapshot = JSON.parse(process.env.RELEASE_BASELINE ?? "null");
  const units = (process.env.RELEASE_UNITS ?? "").split(",").filter(Boolean);
  const plan = planRelease(process.cwd(), process.env.RELEASE_SHA, units, snapshot, {
    rebaselineFrom: process.env.RELEASE_REBASELINE_FROM ?? "",
    skipWorkspaceDrillsFor: process.env.SKIP_WORKSPACE_DRILLS_FOR ?? "",
    acceptMissingCoverageFor: process.env.ACCEPT_MISSING_COVERAGE_FOR ?? "",
  });
  console.log(JSON.stringify(plan, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `plan=${JSON.stringify(plan)}\n`);
  }
}
