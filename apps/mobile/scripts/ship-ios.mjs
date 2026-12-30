#!/usr/bin/env node
// Build the iOS production app locally with EAS and submit it to TestFlight.
//
//   pnpm ship:ios                 # daily: non-interactive build + submit
//   pnpm ship:ios --interactive   # first build of a bundle: create certificates/profiles (needs a real TTY)
//   pnpm ship:ios --no-submit     # build only, keep the .ipa in apps/mobile/build/
//
// `eas.json` sets `requireCommit`, so the working tree must be clean: EAS builds a clone of HEAD.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  buildArgs,
  developerDirOverride,
  iosBuildIdentity,
  parseShipArgs,
  shipEnv,
  submitAndTag,
  submitIos,
} from "./ship-ios-config.mjs";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const options = parseShipArgs(process.argv.slice(2));
const ios = submitIos(JSON.parse(readFileSync(join(mobileRoot, "eas.json"), "utf8")));

const keyPath = resolve(mobileRoot, ios.ascApiKeyPath);
if (!existsSync(keyPath)) {
  fail(
    `Missing App Store Connect API key at ${keyPath}. Download the .p8 for key ${ios.ascApiKeyId} and place it there (gitignored).`,
  );
}

if (options.submit) {
  const hold = resolve(mobileRoot, "../../tooling/check/mobile-release-hold.mjs");
  const { status } = spawnSync(process.execPath, [hold], { stdio: "inherit" });
  if (status !== 0) process.exit(1);
}

const developerDir = developerDirOverride({
  env: process.env,
  selected: execFileSync("xcode-select", ["-p"], { encoding: "utf8" }).trim(),
  xcodeApps: readdirSync("/Applications")
    .filter((name) => /^Xcode.*\.app$/.test(name))
    .map((name) => join("/Applications", name)),
});
if (developerDir) console.log(`Using DEVELOPER_DIR=${developerDir}`);

const env = shipEnv({ baseEnv: process.env, ios, mobileRoot, developerDir, home: homedir() });
const output = join(mobileRoot, "build", `sigo-${Date.now()}.ipa`);

const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: mobileRoot,
  encoding: "utf8",
}).trim();
run(buildArgs({ interactive: options.interactive, output }));
if (!existsSync(output)) fail(`eas build finished but ${output} was not written.`);
console.log(`Built ${output}`);

if (!options.submit) {
  console.log("Build only. Use pnpm ship:ios for a tagged upload.");
  process.exit(0);
}

const tag = submitAndTag(
  { cwd: mobileRoot, commit, path: output, ...iosBuildIdentity(output) },
  run,
);
console.log(`Published ${tag} for the Workspace sync contract check.`);
console.log(
  `Submitted. Apple processing takes 5-15 minutes; check with \`pnpm asc builds\` or https://appstoreconnect.apple.com/apps/${ios.ascAppId}/testflight/ios`,
);

function run(args) {
  console.log(`$ eas ${args.join(" ")}`);
  const result = spawnSync("eas", args, { cwd: mobileRoot, env, stdio: "inherit" });
  if (result.error)
    fail(`Could not start eas (${result.error.message}). Install it with npm i -g eas-cli.`);
  if (result.status !== 0) fail(`eas ${args[0]} exited with code ${result.status}.`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
