#!/usr/bin/env node
// EAS lifecycle hook (`eas-build-post-install`): runs inside the clean EAS checkout after
// dependencies are installed and before prebuild. Local development does these steps by hand.
//  1. Build the workspace packages the app imports; their `exports` point at `dist/`.
//  2. Prepare the Ghostty native libraries for the local terminal-view module.
//  3. Tell `pnpm ship:ios` which commit this checkout holds, so the upload is tagged at it.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(mobileRoot, "../..");
const platform = process.env.EAS_BUILD_PLATFORM;
if (platform !== "ios" && platform !== "android") {
  throw new Error(`Unexpected EAS_BUILD_PLATFORM: ${platform ?? "<unset>"}`);
}

if (process.env.SIGO_BUILD_COMMIT_FILE) {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
  writeFileSync(process.env.SIGO_BUILD_COMMIT_FILE, commit);
}
execFileSync("pnpm", ["exec", "turbo", "run", "build", "--filter=@sigo/mobile^..."], {
  cwd: repoRoot,
  stdio: "inherit",
});
execFileSync(process.execPath, ["scripts/prepare-ghostty.mjs", platform], {
  cwd: mobileRoot,
  stdio: "inherit",
});
