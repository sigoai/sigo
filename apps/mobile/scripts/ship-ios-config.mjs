// Helpers for `pnpm ship:ios`: everything that decides how the local EAS build and the
// TestFlight submit are invoked lives here so it can be unit tested without spawning eas.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** Apple team type of team 724DYNL74A; without it interactive credential setup defaults to Enterprise and Apple answers 403. */
export const APPLE_TEAM_TYPE = "INDIVIDUAL";

export const PROFILE = "production";

/** Parse `ship:ios` flags; unknown flags throw so a typo never silently changes behavior. */
export function parseShipArgs(argv) {
  const usage = "Usage: pnpm ship:ios [--interactive] [--no-submit] | --ipa <path>";
  const options = { interactive: false, submit: true };
  const rest = [...argv];
  while (rest.length > 0) {
    const arg = rest.shift();
    if (arg === "--interactive") options.interactive = true;
    else if (arg === "--no-submit") options.submit = false;
    else if (arg === "--ipa") {
      options.ipa = rest.shift();
      if (!options.ipa || options.ipa.startsWith("--"))
        throw new Error(`--ipa needs a path. ${usage}`);
    } else throw new Error(`Unknown flag ${arg}. ${usage}`);
  }
  if (options.ipa && (options.interactive || !options.submit))
    throw new Error(`--ipa submits a finished build and takes no other flag. ${usage}`);
  return options;
}

/** Read the iOS submit profile and reject missing fields before a 20-minute build is spent. */
export function submitIos(easJson) {
  const ios = easJson?.submit?.[PROFILE]?.ios;
  const required = ["ascApiKeyPath", "ascApiKeyId", "ascApiKeyIssuerId", "ascAppId", "appleTeamId"];
  const missing = required.filter((key) => typeof ios?.[key] !== "string" || ios[key] === "");
  if (missing.length > 0) {
    throw new Error(`eas.json submit.${PROFILE}.ios is missing: ${missing.join(", ")}`);
  }
  return ios;
}

/**
 * Pick a full Xcode when `xcode-select` points at Command Line Tools, which cannot archive.
 * Returns undefined when the current selection already works or the caller set DEVELOPER_DIR.
 */
export function developerDirOverride({ env, selected, xcodeApps }) {
  if (env.DEVELOPER_DIR) return undefined;
  if (!selected.includes("CommandLineTools")) return undefined;
  const newest = [...xcodeApps].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
  if (!newest) {
    throw new Error(
      "xcode-select points at Command Line Tools and no /Applications/Xcode*.app exists.",
    );
  }
  return `${newest}/Contents/Developer`;
}

/**
 * Environment for eas: App Store Connect API key auth (no Apple ID, no 2FA) plus the team type.
 * eas fetches its local build plugin through npx; a private npm cache avoids root-owned files
 * that older npm versions left in ~/.npm (EACCES).
 */
export function shipEnv({ baseEnv, ios, mobileRoot, developerDir, home }) {
  return {
    ...baseEnv,
    npm_config_cache: baseEnv.npm_config_cache ?? join(home, ".eas-npm-cache"),
    EAS_BUILD_NO_EXPO_GO_WARNING: "true",
    EXPO_ASC_API_KEY_PATH: resolve(mobileRoot, ios.ascApiKeyPath),
    EXPO_ASC_KEY_ID: ios.ascApiKeyId,
    EXPO_ASC_ISSUER_ID: ios.ascApiKeyIssuerId,
    EXPO_APPLE_TEAM_ID: ios.appleTeamId,
    EXPO_APPLE_TEAM_TYPE: APPLE_TEAM_TYPE,
    ...(developerDir ? { DEVELOPER_DIR: developerDir } : {}),
  };
}

export function buildArgs({ interactive, output }) {
  return [
    "build",
    "--platform",
    "ios",
    "--profile",
    PROFILE,
    "--local",
    "--output",
    output,
    ...(interactive ? [] : ["--non-interactive"]),
  ];
}

export function submitArgs({ path }) {
  return ["submit", "--platform", "ios", "--profile", PROFILE, "--path", path, "--non-interactive"];
}

/** EAS increments the remote build number. Read the signed app, not the local Expo config. */
export function iosBuildIdentity(path) {
  const info = execFileSync("unzip", ["-p", path, "Payload/*.app/Info.plist"]);
  const read = (key) =>
    execFileSync("plutil", ["-extract", key, "raw", "-o", "-", "-"], {
      input: info,
      encoding: "utf8",
    }).trim();
  return { version: read("CFBundleShortVersionString"), build: read("CFBundleVersion") };
}

/**
 * The file beside an IPA that names the commit it was built from. The EAS checkout writes it
 * (`eas-post-install.mjs`): EAS clones the repository minutes after it starts, and HEAD can move until then.
 */
export const buildCommitFile = (ipa) => `${ipa}.commit`;

export function readBuildCommit(ipa) {
  const file = buildCommitFile(ipa);
  let commit;
  try {
    commit = readFileSync(file, "utf8").trim();
  } catch (error) {
    throw new Error(`${file} is missing, so the commit of this build is not known.`, {
      cause: error,
    });
  }
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error(`${file} names no commit.`);
  return commit;
}

/**
 * Wait until Apple has processed an upload. `readState` answers undefined while App Store Connect does not
 * list the build yet. One failed read does not end the wait; the last answer is named when time is up.
 */
export async function waitUntilValid(
  readState,
  { attempts = 60, intervalMs = 30_000, sleep = delay } = {},
) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await sleep(intervalMs);
    try {
      last = (await readState()) ?? "not listed yet";
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
      continue;
    }
    if (last === "VALID") return;
    if (last === "INVALID" || last === "FAILED")
      throw new Error(`Apple refused the build: ${last}. The reason is in the mail from Apple.`);
  }
  throw new Error(`Apple has not finished processing the build. Last answer: ${last}.`);
}

/** A retry after a failed push can publish the same tag without submitting the IPA twice. */
export function submitAndTag({ cwd, commit, path, version, build }, submit) {
  const tag = `mobile-v${version}-${build}`;
  if (!/^mobile-v\d+\.\d+\.\d+-\d+(?:\.\d+)*$/u.test(tag))
    throw new Error(`Invalid iOS build identity: ${tag}`);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  if (git("tag", "--list", tag)) {
    if (git("rev-parse", `${tag}^{commit}`) !== commit)
      throw new Error(`${tag} already points to another commit.`);
  } else {
    submit(submitArgs({ path }));
    git("tag", "-a", tag, "-m", `Accepted iOS upload ${version} (${build})`, commit);
  }
  const ref = `refs/tags/${tag}`;
  try {
    git("push", "origin", ref);
  } catch (error) {
    throw new Error(`Upload accepted. Retry publishing its tag with git push origin ${ref}.`, {
      cause: error,
    });
  }
  return tag;
}
