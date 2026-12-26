// Decides whether an automatic Web release waits for a Desktop release (ADR-0108): a Web that no
// published computer can talk to only tells people to install an update that does not exist.
import { appendFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import {
  environmentProtocolAt,
  publishedDesktop,
  waitsForDesktop,
} from "./environment-protocol.mjs";
import { git } from "./git.mjs";

/** The protocol of production, or undefined when its commit is not in this repository. */
export function liveProtocol(cwd, sha) {
  if (!sha) return undefined;
  try {
    git(cwd, ["cat-file", "-e", `${sha}^{commit}`]);
  } catch {
    // A rebaselined production can run a commit that main never had.
    return undefined;
  }
  return environmentProtocolAt(cwd, sha);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = process.cwd();
  const candidate = environmentProtocolAt(cwd, process.env.RELEASE_SHA);
  const live = liveProtocol(cwd, JSON.parse(process.env.RELEASE_BASELINE ?? "null")?.sha);
  const { version, protocol } = await publishedDesktop(cwd);
  const held = waitsForDesktop({ candidate, published: protocol, live });
  if (held) {
    console.log(
      `::warning::Not released: this commit speaks Environment protocol ${candidate}, and Desktop ${version} speaks ${protocol}. ` +
        "Publish Desktop, then run the Release workflow. For an urgent fix, run it with ahead-of-desktop.",
    );
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `held=${held}\n`);
}
