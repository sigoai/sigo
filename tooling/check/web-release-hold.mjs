// Decides whether an official release (Service and Web) waits for a Desktop release. Two versions
// have to be published in Desktop first: the Environment protocol (ADR-0108), or Web only tells
// people to install an update that does not exist, and the Workspace sync contract (ADR-0090), or
// every installed Desktop and CLI stops syncing without an update to install.
import { appendFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import {
  environmentProtocolAt,
  publishedDesktop,
  waitsForDesktop,
} from "./environment-protocol.mjs";
import { git } from "./git.mjs";

const SYNC_CONTRACT = "contexts/workspaces/src/contract/sync-contract-version.ts";

export function syncContractAt(cwd, ref) {
  const source = git(cwd, ["show", `${ref}:${SYNC_CONTRACT}`]);
  const version = Number(/WORKSPACE_SYNC_CONTRACT_VERSION = (\d+);/u.exec(source)?.[1]);
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(`${SYNC_CONTRACT} does not state one Workspace sync contract version.`);
  }
  return version;
}

const COUPLED_VERSIONS = [
  { name: "Environment protocol", at: environmentProtocolAt },
  { name: "Workspace sync contract", at: syncContractAt },
];

/** Whether the commit of production is in this repository. A rebaselined production can run one that main never had. */
function hasCommit(cwd, sha) {
  if (!sha) return false;
  try {
    git(cwd, ["cat-file", "-e", `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Why `candidate` waits for a Desktop release, one line for each version; empty when it can go out.
 * @param {string} cwd
 * @param {{ candidate: string, live: string | null | undefined, desktop: { version: string, tag: string } }} release
 */
export function releaseHolds(cwd, { candidate, live, desktop }) {
  const known = hasCommit(cwd, live);
  return COUPLED_VERSIONS.flatMap(({ name, at }) => {
    const wanted = at(cwd, candidate);
    const published = at(cwd, desktop.tag);
    const current = known ? at(cwd, live) : undefined;
    return waitsForDesktop({ candidate: wanted, published, live: current })
      ? [`${name} ${wanted}, and Desktop ${desktop.version} speaks ${published}`]
      : [];
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = process.cwd();
  const holds = releaseHolds(cwd, {
    candidate: process.env.RELEASE_SHA,
    live: JSON.parse(process.env.RELEASE_BASELINE ?? "null")?.sha,
    desktop: await publishedDesktop(cwd),
  });
  if (holds.length > 0) {
    console.log(
      `::warning::Not released: this commit speaks ${holds.join("; ")}. ` +
        "Publish Desktop, then run the Release workflow. For an urgent fix, run it with ahead-of-desktop.",
    );
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `held=${holds.length > 0}\n`);
}
