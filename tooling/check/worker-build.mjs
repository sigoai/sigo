// Builds Cloudflare Worker bundles (and their upstream workspace dependencies) via Turbo
// before Miniflare-based Vitest suites execute, so tests never read missing or stale dist files.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { acquirePidLock } from "./pid-lock.mjs";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const LOCK_POLL_MS = 100;
const STRIPPED_TURBO_ENV_VARS = [
  "TURBO_FORCE",
  "TURBO_CACHE",
  "TURBO_NO_CACHE",
  "TURBO_REMOTE_ONLY",
  "TURBO_HASH",
  "TURBO_INVOCATION_DIR",
  "TURBO_RUN_SUMMARY",
];

function buildTurboEnv(sourceEnv) {
  const env = { ...sourceEnv };
  for (const key of STRIPPED_TURBO_ENV_VARS) {
    delete env[key];
  }
  // Vitest injects NODE_ENV=test, which is included in turbo.json globalEnv and would otherwise
  // miss the cache populated by normal builds (where NODE_ENV is unset).
  if (env.NODE_ENV === "test") {
    delete env.NODE_ENV;
  }
  return env;
}

function turboBinaryName() {
  return process.platform === "win32" ? "turbo.cmd" : "turbo";
}

function resolveTurboBin(cwd) {
  const bin = turboBinaryName();
  for (const root of [cwd, REPO_ROOT]) {
    const candidate = join(root, "node_modules", ".bin", bin);
    if (existsSync(candidate)) return candidate;
  }
  return bin;
}

/** Serialize concurrent Worker builds in the same workspace so parallel suites do not race on dist/. */
function acquireBuildLock(cwd) {
  return acquirePidLock(join(cwd, ".turbo", "sigo-worker-build.lock"), { pollMs: LOCK_POLL_MS });
}

/**
 * Build the given workspace Worker packages (and their upstream `^build` dependencies) via Turbo.
 * Throws a clear error including command output if Turbo cannot run or exits non-zero.
 */
export function buildWorkerPackages(packages, options = {}) {
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new Error("buildWorkerPackages requires at least one workspace package name.");
  }
  const cwd = options.cwd ?? REPO_ROOT;
  const turbo = options.turboBin ?? resolveTurboBin(cwd);
  const env = buildTurboEnv(options.env ?? process.env);
  const args = [
    "run",
    "build",
    "--output-logs=errors-only",
    "--ui=stream",
    ...packages.map((pkg) => `--filter=${pkg}`),
  ];

  const release = acquireBuildLock(cwd);
  try {
    const result = spawnSync(turbo, args, {
      cwd,
      env,
      encoding: "utf8",
      maxBuffer: MAX_OUTPUT_BYTES,
    });
    if (result.error) {
      throw new Error(
        `Failed to invoke turbo to build Worker packages (${packages.join(", ")}): ${result.error.message}`,
      );
    }
    if (result.status !== 0) {
      const output = [result.stderr?.trim(), result.stdout?.trim()].filter(Boolean).join("\n");
      const reason =
        result.status !== null ? `exit code ${result.status}` : `signal ${result.signal}`;
      throw new Error(
        `Failed to build Worker packages (${packages.join(", ")}) via turbo (${reason})${output ? `:\n${output}` : "."}`,
      );
    }
  } finally {
    release();
  }
}
