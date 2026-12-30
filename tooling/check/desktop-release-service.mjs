// The two places where a Desktop release meets the Service in production.
//
//   ready <tag>          fails when production does not serve the Workspace sync contract of the tag.
//                        A Desktop published before that could not sync (ADR-0090).
//   web-candidate <tag>  prints the commit to release Web from once this Desktop is published.
import process from "node:process";
import { pathToFileURL } from "node:url";

import { clientRelease } from "./client-release.mjs";
import { environmentProtocolAt } from "./environment-protocol.mjs";
import { git } from "./git.mjs";
import { serves, syncContractRangeAt } from "./sync-contract-range.mjs";

const SERVICE_VERSION = "https://api.sigo.sh/version";

export async function productionService(request = fetch) {
  const response = await request(SERVICE_VERSION, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${SERVICE_VERSION} answered ${response.status}.`);
  const { sha } = await response.json();
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/u.test(sha))
    throw new Error(`${SERVICE_VERSION} names no commit.`);
  return sha;
}

/** Throws unless the Service at `service` serves the contract that `desktop` speaks. */
export function assertServiceReady(cwd, { desktop, service }) {
  const { version } = syncContractRangeAt(cwd, desktop);
  const range = syncContractRangeAt(cwd, service);
  if (serves(range, version)) return;
  throw new Error(
    `Desktop speaks Workspace sync contract ${version}, but production (${service}) serves ${range.oldest} to ${range.version}. ` +
      "Release the Service first: check the last Release run of main, then retry.",
  );
}

/** What production serves when this Desktop can talk to it, else the commit of the Desktop itself. */
export function webCandidate(cwd, { desktop, service }) {
  const commit = git(cwd, ["rev-parse", `${desktop}^{commit}`]);
  const client = clientRelease(cwd, commit);
  if (client) {
    if (client.service !== service) throw new Error("The approved Service changed");
    return commit;
  }
  return environmentProtocolAt(cwd, service) <= environmentProtocolAt(cwd, desktop)
    ? service
    : git(cwd, ["rev-parse", `${desktop}^{commit}`]).trim();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, desktop] = process.argv.slice(2);
  if (!desktop || (command !== "ready" && command !== "web-candidate"))
    throw new Error("usage: desktop-release-service.mjs <ready|web-candidate> <tag>");
  const release = { desktop, service: await productionService() };
  if (command === "ready") assertServiceReady(process.cwd(), release);
  else console.log(webCandidate(process.cwd(), release));
}
