#!/usr/bin/env node
// Build the iOS production app locally with EAS and submit it to TestFlight.
//
//   pnpm ship:ios                 # daily: non-interactive build + submit, then wait until Apple says VALID
//   pnpm ship:ios --interactive   # first build of a bundle: create certificates/profiles (needs a real TTY)
//   pnpm ship:ios --no-submit     # build only, keep the .ipa in apps/mobile/build/
//   pnpm ship:ios --ipa <path>    # submit a finished build, or go on after a failed submit or tag push
//
// It waits for neither CI nor a Desktop release.
// `eas.json` sets `requireCommit`, so the working tree must be clean: EAS builds a clone of HEAD.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  buildArgs,
  buildCommitFile,
  developerDirOverride,
  iosBuildIdentity,
  parseShipArgs,
  readBuildCommit,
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

const developerDir = developerDirOverride({
  env: process.env,
  selected: execFileSync("xcode-select", ["-p"], { encoding: "utf8" }).trim(),
  xcodeApps: readdirSync("/Applications")
    .filter((name) => /^Xcode.*\.app$/.test(name))
    .map((name) => join("/Applications", name)),
});
if (developerDir) console.log(`Using DEVELOPER_DIR=${developerDir}`);

const env = shipEnv({ baseEnv: process.env, ios, mobileRoot, developerDir, home: homedir() });
const ipa = options.ipa ? resolve(process.env.INIT_CWD ?? process.cwd(), options.ipa) : build();
if (!options.submit) {
  console.log(`Build only. Upload it with pnpm ship:ios --ipa ${ipa}`);
  process.exit(0);
}

if (!existsSync(ipa)) fail(`${ipa} does not exist.`);
const commit = readBuildCommit(ipa);
const identity = iosBuildIdentity(ipa);
const tag = submitAndTag({ cwd: mobileRoot, commit, path: ipa, ...identity }, run);
console.log(`Submitted. Published ${tag} for the Workspace sync contract check.`);
node(resolve(mobileRoot, "../../tooling/check/mobile-desktop-notice.mjs"), commit);
process.exitCode = node(
  join(mobileRoot, "scripts/asc.mjs"),
  "wait",
  identity.version,
  identity.build,
);

function build() {
  const output = join(mobileRoot, "build", `sigo-${Date.now()}.ipa`);
  // The EAS checkout writes its commit here before eas itself writes the IPA.
  mkdirSync(dirname(output), { recursive: true });
  env.SIGO_BUILD_COMMIT_FILE = buildCommitFile(output);
  run(buildArgs({ interactive: options.interactive, output }));
  if (!existsSync(output)) fail(`eas build finished but ${output} was not written.`);
  console.log(`Built ${output} from ${readBuildCommit(output)}`);
  return output;
}

function node(...args) {
  return spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1;
}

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
