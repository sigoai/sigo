// Checks that a change that old apps or computers cannot read also raises the Environment protocol
// version (ADR-0108). The version is the only answer to "can these two talk", so a break without a
// raise would connect two sides that then fail call by call.
//
// The comparison is against the last stable Desktop release, not against main: that is what people
// have installed, and a commit on main compared with main would always pass. Several breaks
// between two releases need one raise.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  environmentProtocolAt,
  latestDesktopTag,
  workingEnvironmentProtocol,
} from "./environment-protocol.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** The exit status of `buf breaking` when it found a break. */
const BUF_BREAKS = 100;

function resolveBufScript() {
  const requireFromRoot = createRequire(path.join(repoRoot, "package.json"));
  const pkgPath = requireFromRoot.resolve("@bufbuild/buf/package.json");
  return path.join(path.dirname(pkgPath), "bin", "buf");
}

export function runProtoBreaking({
  cwd = repoRoot,
  stdio = "inherit",
  runBuf = (ref) =>
    spawnSync(process.execPath, [resolveBufScript(), "breaking", "--against", `.git#ref=${ref}`], {
      cwd,
      stdio,
    }),
  log = (message) => console.log(message),
} = {}) {
  const tag = latestDesktopTag(cwd);
  const released = environmentProtocolAt(cwd, tag);
  const current = workingEnvironmentProtocol(cwd);
  if (current < released) {
    throw new Error(`Environment protocol ${current} is older than ${released} of ${tag}.`);
  }
  const result = runBuf(tag);
  if (result.error) throw result.error;
  if (result.status === 0) return { exitCode: 0, tag };
  // Any other status means that buf could not compare the two.
  if (result.status !== BUF_BREAKS) return { exitCode: result.status ?? 1, tag };
  if (current > released) {
    log(`[proto:breaking] ${tag} speaks protocol ${released}, this tree ${current}: allowed.`);
    return { exitCode: 0, tag };
  }
  log(
    `[proto:breaking] This tree breaks ${tag} but both speak Environment protocol ${released}. ` +
      "Keep the change additive, or raise SUPPORTED_PROTOCOL_VERSIONS and environmentHello.",
  );
  return { exitCode: BUF_BREAKS, tag };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(runProtoBreaking().exitCode);
