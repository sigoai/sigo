// Installs the NSH CLI that .github/workflows/nsh-cli.yml built once from crates.io (ADR-0106).
// The SHA-256 in apps/desktop/nsh-cli-prebuilt.json is what is trusted, not the place that serves
// the archive, so release jobs may use it where they may not restore an Actions cache.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { NSH_VERSION } from "./nsh-cli.mjs";

const PINS_PATH = join(dirname(dirname(fileURLToPath(import.meta.url))), "nsh-cli-prebuilt.json");
const RELEASES = "https://github.com/sigoai/sigo/releases/download";
const ATTEMPTS = 3;
const ATTEMPT_TIMEOUT_MS = 60_000;

export const NSH_CLI_PINS = JSON.parse(readFileSync(PINS_PATH, "utf8"));

/** The pinned archive for a runner such as `macOS-ARM64`, or undefined when none is pinned. */
export function prebuiltAsset(platform, version = NSH_VERSION, pins = NSH_CLI_PINS) {
  const sha256 = pins.version === version ? pins.sha256[platform] : undefined;
  if (sha256 === undefined) return undefined;
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(`${PINS_PATH} has an invalid SHA-256 for ${platform}.`);
  }
  return { sha256, url: `${RELEASES}/nsh-cli-v${version}/nsh-cli-v${version}-${platform}.tar.gz` };
}

async function download(url, fetchImpl) {
  let failure;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      failure = `HTTP ${response.status}`;
    } catch (error) {
      failure = error.message;
    }
  }
  console.log(`::warning::Could not download ${url} (${failure}).`);
  return undefined;
}

/**
 * Installs the asset as `<root>/bin/nsh`. Returns false when it cannot be downloaded, so the caller
 * builds the same version from source. Throws when the content is not the pinned one.
 */
export async function installPrebuilt(asset, root, fetchImpl = fetch) {
  const archive = await download(asset.url, fetchImpl);
  if (!archive) return false;
  const actual = createHash("sha256").update(archive).digest("hex");
  if (actual !== asset.sha256) {
    throw new Error(`${asset.url} has SHA-256 ${actual}, expected ${asset.sha256}.`);
  }
  const work = mkdtempSync(join(tmpdir(), "sigo-nsh-cli-"));
  try {
    const path = join(work, "nsh.tar.gz");
    writeFileSync(path, archive);
    mkdirSync(join(root, "bin"), { recursive: true });
    execFileSync("tar", ["-xzf", path, "-C", join(root, "bin"), "nsh"], { stdio: "inherit" });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return true;
}

async function main([root]) {
  const { RUNNER_OS, RUNNER_ARCH, GITHUB_OUTPUT } = process.env;
  if (!root || !RUNNER_OS || !RUNNER_ARCH || !GITHUB_OUTPUT) {
    throw new Error("Usage, in a workflow step: node nsh-cli-prebuilt.mjs <install-root>");
  }
  const platform = `${RUNNER_OS}-${RUNNER_ARCH}`;
  const asset = prebuiltAsset(platform);
  if (!asset) console.log(`No prebuilt NSH CLI ${NSH_VERSION} is pinned for ${platform}.`);
  const installed = asset !== undefined && (await installPrebuilt(asset, resolve(root)));
  appendFileSync(GITHUB_OUTPUT, `installed=${installed}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
