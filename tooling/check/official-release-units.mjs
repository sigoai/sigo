// Decides what an official release moves: the Service (API and Relay), Web, or both.
//
// The Service never waits for Desktop. It serves every Workspace sync contract that a published client
// speaks, which `pnpm check:sync-contract` proves before `ci-ok` and this script asserts again (ADR-0090).
// Web talks to the Host daemon of a computer, so it waits for a Desktop that speaks its Environment
// protocol, or it would ask people to install an update that does not exist (ADR-0108).
import { appendFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import {
  environmentProtocolAt,
  latestDesktopTag,
  publishedDesktop,
  waitsForDesktop,
} from "./environment-protocol.mjs";
import { git } from "./git.mjs";
import { serves, syncContractRangeAt } from "./sync-contract-range.mjs";

const SCOPES = { all: ["service", "web"], service: ["service"], web: ["web"] };

function succeeds(cwd, args) {
  try {
    git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

/** A rebaselined production can run a commit that this repository never had. */
const hasCommit = (cwd, sha) =>
  Boolean(sha) && succeeds(cwd, ["cat-file", "-e", `${sha}^{commit}`]);
const contains = (cwd, sha, ancestor) =>
  succeeds(cwd, ["merge-base", "--is-ancestor", ancestor, sha]);

function assertServes(cwd, service, client, name) {
  const range = syncContractRangeAt(cwd, service);
  const { version } = syncContractRangeAt(cwd, client);
  if (serves(range, version)) return;
  throw new Error(
    `The Service serves Workspace sync contracts ${range.oldest} to ${range.version}, but ${name} speaks ${version}.`,
  );
}

/** Why Web does not go out now, or null when it does. */
function webNotice(cwd, { candidate, scope, live, desktop, aheadOfDesktop }) {
  const known = hasCommit(cwd, live?.web);
  if (scope === "web" && known && contains(cwd, live.web, candidate))
    return `Web not released: production already has ${candidate}.`;
  if (aheadOfDesktop) return null;
  if (!desktop.published)
    return "Web held: the Desktop update feed could not be read. The next release tries again.";
  const wanted = environmentProtocolAt(cwd, candidate);
  const published = environmentProtocolAt(cwd, desktop.tag);
  const current = known ? environmentProtocolAt(cwd, live.web) : undefined;
  return waitsForDesktop({ candidate: wanted, published, live: current })
    ? `Web held: it speaks Environment protocol ${wanted}, and Desktop ${desktop.version} speaks ${published}. ` +
        "It goes out by itself once a Desktop with that protocol is published. " +
        "For an urgent fix, run the Release workflow with ahead-of-desktop."
    : null;
}

/**
 * @param {string} cwd
 * @param {object} release
 * @param {string} release.candidate
 * @param {"all" | "service" | "web"} release.scope
 * @param {{ service: string, web: string } | null} release.live commits in production
 * @param {{ version: string, tag: string, published: boolean }} release.desktop
 * @param {boolean} [release.aheadOfDesktop]
 * @param {boolean} [release.skipReleased] leave out what production has already, at this commit or a later
 *   one. A manual dispatch does not, so that it can deploy a commit again.
 * @returns {{ units: string[], notice: string | null }}
 */
export function releaseUnits(cwd, release) {
  const { candidate, scope, live, desktop } = release;
  if (!Object.hasOwn(SCOPES, scope)) throw new Error(`Unknown release scope ${scope}.`);
  let units = SCOPES[scope];
  const notices = [];
  if (release.skipReleased) {
    const released = units.filter(
      (unit) => hasCommit(cwd, live?.[unit]) && contains(cwd, live[unit], candidate),
    );
    units = units.filter((unit) => !released.includes(unit));
    if (released.length > 0)
      notices.push(`Already in production: ${released.join(", ")} at ${candidate} or later.`);
  }
  const held = units.includes("web") ? webNotice(cwd, release) : null;
  if (held) {
    units = units.filter((unit) => unit !== "web");
    notices.push(held);
  }

  if (units.includes("service")) {
    assertServes(cwd, candidate, desktop.tag, `Desktop ${desktop.version}`);
    if (!units.includes("web") && hasCommit(cwd, live?.web))
      assertServes(cwd, candidate, live.web, "Web in production");
  } else if (units.includes("web") && live) {
    assertServes(cwd, live.service, candidate, "this Web");
  }
  return { units, notice: notices.join(" ") || null };
}

/** The Desktop in the update feed. The Service must not wait for the feed, so the newest tag stands in. */
export async function currentDesktop(cwd, request = fetch) {
  try {
    return { ...(await publishedDesktop(cwd, request)), published: true };
  } catch (error) {
    console.log(`::warning::${error instanceof Error ? error.message : String(error)}`);
    const tag = latestDesktopTag(cwd);
    return { version: tag.slice("desktop-v".length), tag, published: false };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = process.cwd();
  const { units, notice } = releaseUnits(cwd, {
    candidate: process.env.RELEASE_SHA,
    scope: process.env.RELEASE_SCOPE || "all",
    live: JSON.parse(process.env.RELEASE_BASELINE ?? "null")?.shas ?? null,
    desktop: await currentDesktop(cwd),
    aheadOfDesktop: process.env.AHEAD_OF_DESKTOP === "true",
    skipReleased: process.env.SKIP_RELEASED === "true",
  });
  const lines = [`Releasing: ${units.join(", ") || "nothing"}`, ...(notice ? [notice] : [])];
  if (notice) console.log(`::warning::${notice}`);
  console.log(lines[0]);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n\n")}\n`);
  appendFileSync(process.env.GITHUB_OUTPUT, `units=${units.join(",")}\n`);
}
