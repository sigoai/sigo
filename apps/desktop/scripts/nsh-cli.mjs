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

const APP_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = dirname(dirname(APP_DIR));
// Minimum NSH CLI version; .github/actions/setup-nsh pins the same version (asserted by
// tooling/tests/desktop-nsh-release.test.mjs).
export const NSH_VERSION = "0.10.1";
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
    `Unable to locate the \`nsh\` (>= ${NSH_VERSION}) CLI executable. Install \`nsh\` on PATH or set NSH_BIN.`,
  );
}

function repoTscPath() {
  const localTsc = join(REPO_ROOT, "node_modules", ".bin", "tsc");
  return existsSync(localTsc) ? localTsc : undefined;
}

function runNsh(args, { cwd = APP_DIR, env = process.env } = {}) {
  const bin = resolveNshBin(env);
  const result = spawnSync(bin, args, {
    cwd,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

/**
 * Environment for `nsh test`: a throwaway state directory and no inherited core, credentials or
 * daemon management, so tests never reach the developer's Host daemon, account or Keychain.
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
  const stateRoot = mkdtempSync(join(tmpdir(), "sigo-nsh-test-"));
  try {
    return runNsh(["test", ".", ...args], { env: testEnvironment(stateRoot) });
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
  const automationConfig = {
    ...releaseConfig,
    dependencies: {
      ...releaseConfig.dependencies,
      "sigo-native": {
        path: join(APP_DIR, "ext", "sigo-native"),
        features: ["automation"],
      },
    },
  };
  writeFileSync(join(stageDir, "nsh.json"), `${JSON.stringify(automationConfig, null, 2)}\n`);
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
  const distDir = join(REPO_ROOT, "apps", "web", "dist");
  const indexPath = join(distDir, "index.html");
  if (!existsSync(indexPath) || env.SIGO_BUILD_WEB === "1") {
    const build = spawnSync("pnpm", ["--filter", "@sigo/web", "build"], {
      cwd: REPO_ROOT,
      env,
      stdio: "inherit",
    });
    if (build.error) throw build.error;
    if ((build.status ?? 1) !== 0) {
      throw new Error(`Failed to build @sigo/web (exit ${build.status ?? 1})`);
    }
  }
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
      "Usage: node apps/desktop/scripts/nsh-cli.mjs <run|check|build|test|package|package-automation> [args...]",
    );
    return 2;
  }

  switch (command) {
    case "run":
    case "dev":
      return runNsh(["run", ".", ...rest]);
    case "check": {
      const tsc = repoTscPath();
      return runNsh(["check", ".", ...(tsc ? ["--tsc", tsc] : []), ...rest]);
    }
    case "build":
      return runNsh(["build", ".", ...rest]);
    case "test":
      return runTests(rest);
    case "package": {
      const outDir = resolve(APP_DIR, ".nsh/out/release");
      const status = runNsh([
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
      const status = runNsh(
        ["package", "--target", "macos", "--sign", "-", "--out", outDir, ".", ...rest],
        { cwd: stageDir },
      );
      if (status !== 0) return status;
      bundleWebDistIntoApp(join(outDir, "Sigo.app"));
      return 0;
    }
    default:
      return runNsh([command, ...rest]);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
