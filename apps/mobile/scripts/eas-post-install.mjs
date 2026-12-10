#!/usr/bin/env node
// EAS lifecycle hook (`eas-build-post-install`): runs inside the clean EAS checkout after
// dependencies are installed and before prebuild. Local development does these steps by hand.
//  1. Build the workspace packages the app imports; their `exports` point at `dist/`.
//  2. Download the Ghostty native libraries into expo-libghostty for the target platform.
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(mobileRoot, "../..");
const platform = process.env.EAS_BUILD_PLATFORM;
if (platform !== "ios" && platform !== "android") {
  throw new Error(`Unexpected EAS_BUILD_PLATFORM: ${platform ?? "<unset>"}`);
}

execFileSync("pnpm", ["exec", "turbo", "run", "build", "--filter=@sigo/mobile^..."], {
  cwd: repoRoot,
  stdio: "inherit",
});
execFileSync(process.execPath, ["scripts/prepare-ghostty.mjs", platform], {
  cwd: mobileRoot,
  stdio: "inherit",
});
