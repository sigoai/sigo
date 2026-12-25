// Portable NSH CLI wrapper for apps/desktop (ADR-0087).
// Resolves the `nsh` executable from NSH_BIN, the versioned per-user cache, or PATH, and supports
// staging an automation-enabled test build without touching the release `apps/desktop/nsh.json`.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { assertNoWebWorkbench } from "./check-no-web-workbench.mjs";
import { runWithCommittedLock } from "./nsh-lock.mjs";

const APP_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = dirname(dirname(APP_DIR));
// The exact NSH version, read from the single source `nsh.json` `"nsh"` (`=X.Y.Z`). The workspace
// nsh crates, the CLI cache path below and .github/actions/setup-nsh (via `version`) all follow it.
export const NSH_VERSION = readPinnedNshVersion(join(APP_DIR, "nsh.json"));

function readPinnedNshVersion(manifestPath) {
  const requirement = JSON.parse(readFileSync(manifestPath, "utf8")).nsh;
  const version =
    typeof requirement === "string" ? /^=(\d+\.\d+\.\d+)$/.exec(requirement)?.[1] : undefined;
  if (!version) {
    throw new Error(
      `${manifestPath} "nsh" must pin an exact version like "=0.10.1" (got ${JSON.stringify(requirement)}).`,
    );
  }
  return version;
}

// `cargo install --root` layout produced by .github/actions/setup-nsh.
export const DEFAULT_CACHE_BIN = join(
  homedir(),
  ".cache",
  "sigo-nsh",
  `nsh-v${NSH_VERSION}`,
  "bin",
  "nsh",
);

export function resolveNshBin(env = process.env) {
  const configured = env.NSH_BIN?.trim();
  if (configured) {
    if (!existsSync(configured)) {
      throw new Error(`NSH_BIN points to a missing executable: ${configured}`);
    }
    return configured;
  }
  if (existsSync(DEFAULT_CACHE_BIN)) {
    return DEFAULT_CACHE_BIN;
  }
  const onPath = spawnSync("which", ["nsh"], { encoding: "utf8" });
  if (onPath.status === 0) {
    const resolved = onPath.stdout.trim();
    if (resolved) return resolved;
  }
  throw new Error(
    `Unable to locate the \`nsh\` ${NSH_VERSION} CLI executable. Install it with \`cargo install --locked nsh-cli --version =${NSH_VERSION} --root ${dirname(dirname(DEFAULT_CACHE_BIN))}\`, or set NSH_BIN.`,
  );
}

function repoTscPath() {
  const localTsc = join(REPO_ROOT, "node_modules", ".bin", "tsc");
  return existsSync(localTsc) ? localTsc : undefined;
}

// Cargo explains why it rebuilds a unit only in its fingerprint log, and NSH shows cargo's output
// only when verbose. Upstream Cargo logs under `cargo::core::compiler::fingerprint`; some Cargo
// builds use `cargo::compiler::fingerprint`, so both targets are enabled.
export const WHY_REBUILD_CARGO_LOG =
  "cargo::compiler::fingerprint=info,cargo::core::compiler::fingerprint=info";

/**
 * Environment for an NSH command. `SIGO_NSH_WHY_REBUILD=1` turns on the rebuild diagnosis: NSH
 * runs verbose and cargo logs each rebuilt unit as `fingerprint dirty for ...` (with the changed
 * file, environment variable or dependency) or `fingerprint error for ...` (no previous build). A
 * `CARGO_LOG` the developer already set is kept.
 */
export function nshEnvironment(env = process.env) {
  if (env.SIGO_NSH_WHY_REBUILD !== "1") return env;
  return {
    ...env,
    NSH_VERBOSE: "1",
    CARGO_LOG: env.CARGO_LOG?.trim() ? env.CARGO_LOG : WHY_REBUILD_CARGO_LOG,
  };
}

// Every NSH command runs on the committed Desktop Cargo.lock (ADR-0097 section 1).
function runNsh(args, { cwd = APP_DIR, env = process.env } = {}) {
  const bin = resolveNshBin(env);
  const nshEnv = nshEnvironment(env);
  if (nshEnv !== env) {
    console.error(
      "SIGO_NSH_WHY_REBUILD=1: NSH runs verbose; search the output for `fingerprint dirty for` and `fingerprint error for`.",
    );
  }
  return runWithCommittedLock({ appDir: cwd, ci: Boolean(env.CI) }, () => {
    const result = spawnSync(bin, args, {
      cwd,
      env: nshEnv,
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    return result.status ?? 1;
  });
}

/**
 * Environment for NSH commands that load the native module without being the app the developer
 * uses: a throwaway state directory and no inherited core, credentials or daemon management, so
 * they never reach the developer's Host daemon, logs, account or Keychain. `nsh test` runs the
 * module, and a build runs it once to read its exports.
 */
export function testEnvironment(stateRoot, env = process.env) {
  const { HC_SOCKET: _core, SIGO_TOKEN: _token, SIGO_DEV_KEYCHAIN: _keychain, ...inherited } = env;
  return {
    ...inherited,
    SIGO_STATE_DIR: join(stateRoot, "state"),
    SIGO_TEST_DATA_DIR: join(stateRoot, "data"),
    SIGO_MANAGE_HOST_DAEMON: "0",
  };
}

function runTests(args) {
  if (args.includes("--release")) {
    throw new Error(
      "nsh test --release would use the login Keychain: only debug builds isolate it. Run without --release.",
    );
  }
  return runNshIsolated(["test", ".", ...args]);
}

function runNshIsolated(args, { cwd } = {}) {
  const stateRoot = mkdtempSync(join(tmpdir(), "sigo-nsh-"));
  try {
    return runNsh(args, { cwd, env: testEnvironment(stateRoot) });
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

function stageAutomationApp(stageDir) {
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  cpSync(join(APP_DIR, "App.tsx"), join(stageDir, "App.tsx"));
  cpSync(join(APP_DIR, "theme.json"), join(stageDir, "theme.json"));
  cpSync(join(APP_DIR, "assets"), join(stageDir, "assets"), { recursive: true });
  cpSync(join(APP_DIR, "src"), join(stageDir, "src"), { recursive: true });
  cpSync(join(APP_DIR, "types"), join(stageDir, "types"), { recursive: true });

  const releaseConfig = JSON.parse(readFileSync(join(APP_DIR, "nsh.json"), "utf8"));
  const automationConfig = automationNshConfig(releaseConfig, APP_DIR);
  writeFileSync(join(stageDir, "nsh.json"), `${JSON.stringify(automationConfig, null, 2)}\n`);
}

// The release `nsh.json` declares sigo-native under `"rust"` (the app's own crate, ADR-0097), but
// NSH 0.10.1 takes Cargo features only on `"dependencies"` entries and rejects a crate listed in
// both. The automation build therefore moves the crate to a `"dependencies"` entry that turns on
// its test-only `automation` feature (ADR-0087 section 7); the generated crate graph is otherwise
// the same. `LSBackgroundOnly` keeps a headless test app out of the Dock before its code runs; a shown
// one gets its Dock icon when NSH sets the activation policy.
export function automationNshConfig(releaseConfig, appDir) {
  const { rust, ...rest } = releaseConfig;
  if (typeof rust !== "string") {
    throw new Error(
      `nsh.json "rust" must name the sigo-native crate directory (got ${JSON.stringify(rust)}).`,
    );
  }
  return {
    ...rest,
    dependencies: {
      ...rest.dependencies,
      "sigo-native": { path: resolve(appDir, rust), features: ["automation"] },
    },
    macos: {
      ...rest.macos,
      infoPlist: { ...rest.macos?.infoPlist, LSBackgroundOnly: true },
    },
  };
}

function ensureWebDist(env = process.env) {
  const configured = env.SIGO_WEB_DIST_DIR?.trim();
  if (configured) {
    const indexPath = join(configured, "index.html");
    if (!existsSync(indexPath)) {
      throw new Error(`SIGO_WEB_DIST_DIR does not contain index.html: ${indexPath}`);
    }
    return configured;
  }
  // An existing directory can be stale. Turbo builds or restores the current one, and does not
  // remove files of an older build.
  const distDir = join(REPO_ROOT, "apps", "web", "dist-desktop");
  rmSync(distDir, { recursive: true, force: true });
  const build = spawnSync("pnpm", ["exec", "turbo", "run", "build:desktop", "--filter=@sigo/web"], {
    cwd: REPO_ROOT,
    env,
    stdio: "inherit",
  });
  if (build.error) throw build.error;
  if ((build.status ?? 1) !== 0) {
    throw new Error(`Failed to build @sigo/web (exit ${build.status ?? 1})`);
  }
  const indexPath = join(distDir, "index.html");
  if (!existsSync(indexPath)) {
    throw new Error(`Expected built @sigo/web bundle at ${indexPath}`);
  }
  return distDir;
}

function bundleWebDistIntoApp(appBundle, env = process.env) {
  if (!existsSync(appBundle)) {
    throw new Error(`Expected packaged Sigo.app at ${appBundle}`);
  }
  const webDistSrc = ensureWebDist(env);
  const webDistDest = join(appBundle, "Contents", "Resources", "web-dist");
  rmSync(webDistDest, { recursive: true, force: true });
  mkdirSync(webDistDest, { recursive: true });
  cpSync(webDistSrc, webDistDest, { recursive: true });
  assertNoWebWorkbench(appBundle);

  if (process.platform === "darwin") {
    const sign = spawnSync("codesign", ["--force", "--deep", "--sign", "-", appBundle], {
      cwd: APP_DIR,
      env,
      stdio: "inherit",
    });
    if (sign.error) throw sign.error;
    if ((sign.status ?? 1) !== 0) {
      throw new Error(`Failed to ad-hoc codesign ${appBundle} after bundling web-dist`);
    }
  }
}

function main(argv) {
  const [command, ...rest] = argv;
  if (!command) {
    console.error(
      "Usage: node apps/desktop/scripts/nsh-cli.mjs <version|run|check|build|test|package|package-automation|in <app-dir>> [args...]",
    );
    return 2;
  }

  switch (command) {
    case "version":
      process.stdout.write(`${NSH_VERSION}\n`);
      return 0;
    case "run":
    case "dev":
      return runNsh(["run", ".", ...rest]);
    case "check": {
      const tsc = repoTscPath();
      return runNshIsolated(["check", ".", ...(tsc ? ["--tsc", tsc] : []), ...rest]);
    }
    case "build":
      return runNshIsolated(["build", ".", ...rest]);
    case "test":
      return runTests(rest);
    case "package": {
      const outDir = resolve(APP_DIR, ".nsh/out/release");
      const status = runNshIsolated([
        "package",
        "--target",
        "macos",
        "--sign",
        "-",
        "--out",
        outDir,
        ".",
        ...rest,
      ]);
      if (status !== 0) return status;
      bundleWebDistIntoApp(join(outDir, "Sigo.app"));
      return 0;
    }
    case "package-automation": {
      const stageDir = resolve(APP_DIR, ".nsh/automation-app");
      const outDir = resolve(APP_DIR, ".nsh/out/automation");
      stageAutomationApp(stageDir);
      const status = runNshIsolated(
        ["package", "--target", "macos", "--sign", "-", "--out", outDir, ".", ...rest],
        { cwd: stageDir },
      );
      if (status !== 0) return status;
      bundleWebDistIntoApp(join(outDir, "Sigo.app"));
      return 0;
    }
    case "in": {
      // A staged copy of the app (package-nsh-mac.sh): `in <app-dir> <nsh args...>`.
      const [appDir, ...args] = rest;
      if (!appDir || args.length === 0) {
        console.error("Usage: node apps/desktop/scripts/nsh-cli.mjs in <app-dir> <nsh args...>");
        return 2;
      }
      return runNshIsolated(args, { cwd: resolve(appDir) });
    }
    default:
      return runNsh([command, ...rest]);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
