// Pure helpers for `pnpm ship:ios`: everything that decides how the local EAS build and the
// TestFlight submit are invoked lives here so it can be unit tested without spawning eas.
import { join, resolve } from "node:path";

/** Apple team type of team 724DYNL74A; without it interactive credential setup defaults to Enterprise and Apple answers 403. */
export const APPLE_TEAM_TYPE = "INDIVIDUAL";

export const PROFILE = "production";

/** Parse `ship:ios` flags; unknown flags throw so a typo never silently changes behavior. */
export function parseShipArgs(argv) {
  const options = { interactive: false, submit: true };
  for (const arg of argv) {
    if (arg === "--interactive") options.interactive = true;
    else if (arg === "--no-submit") options.submit = false;
    else throw new Error(`Unknown flag ${arg}. Usage: pnpm ship:ios [--interactive] [--no-submit]`);
  }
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
