import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { repositoryRoot } from "./workspace-sources.ts";

// Dev cores (SIGO-161). Four sources:
// - Daily core (default): herdr-core's default session, showing real terminal data during dev; dev entrypoint neither starts nor stops it.
//   Layouts and Spaces are written to the daily core, so broken branch code can disrupt daily use; agents in worktrees should use `--dev-core`.
// - Shared dev core (`--dev-core`): fixed session name `sigo-dev`, socket and state under `~/.sigo-dev` (overridable via `SIGO_DEV_HOME`),
//   isolated from the daily core. The first `pnpm dev` starts it and later instances reuse it; it belongs to no worktree and is stopped only via `pnpm dev:core stop`.
// - `--isolated`: starts a one-off isolated core via `tooling/accept/isolated-core.sh` (same isolation as acceptance) and deletes it when this instance exits.
// - `--core <socket>`: explicitly connects to the given core; dev entrypoint neither starts nor stops it.

const run = promisify(execFile);

/** Session name of the shared dev core. */
export const DEV_CORE_SESSION = "sigo-dev";

/** Socket of the daily core: `default/default.sock` under the herdr-core state directory. Ignores inherited HC_SOCKET. */
export function dailyCoreSocket(env: NodeJS.ProcessEnv = process.env): string {
  const stateHome = env["XDG_STATE_HOME"];
  const state =
    stateHome && isAbsolute(stateHome)
      ? stateHome
      : join(env["HOME"] || homedir(), ".local", "state");
  return join(state, "herdr-core", "default", "default.sock");
}

/** Shared directory for dev entrypoints: shared dev core and instance registrations. */
export interface DevHome {
  root: string;
  /** Socket of the shared dev core. */
  socket: string;
  /** Registration directory for running instances. */
  instances: string;
}

export function devHome(env: NodeJS.ProcessEnv = process.env): DevHome {
  const configured = env["SIGO_DEV_HOME"];
  if (configured && !isAbsolute(configured))
    throw new Error("SIGO_DEV_HOME must be an absolute path.");
  const root = configured || join(env["HOME"] || homedir(), ".sigo-dev");
  return {
    root,
    socket: join(root, "herdr-core", `${DEV_CORE_SESSION}.sock`),
    instances: join(root, "instances"),
  };
}

/**
 * Variables inherited from outer terminals (herdr terminal, daily shell) that would redirect hc or Host daemon elsewhere.
 * Processes spawned by the dev entrypoint scrub these first before explicitly targeting the desired core.
 */
const INHERITED_CORE_VARIABLES = [
  "HC_SOCKET",
  "HC_SESSION",
  "HC_TERMINAL_SOCKET",
  "HC_TERMINAL_ID",
  "HC_SCOPE",
  "SIGO_CORE_SOCKETS",
  "SIGO_WEB_ORIGIN",
  "SIGO_STATE_DIR",
] as const;

export function scrubCoreEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const scrubbed = { ...env };
  for (const name of INHERITED_CORE_VARIABLES) delete scrubbed[name];
  return scrubbed;
}

/**
 * Environment for running hc against the shared dev core: explicit socket and session name, with core state and runtime dirs under dev home.
 * HOME and hc config inherit the user's own values so shells inside the dev core work just like daily ones.
 */
export function sharedCoreEnvironment(
  home: DevHome,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...scrubCoreEnvironment(env),
    HC_SESSION: DEV_CORE_SESSION,
    HC_SOCKET: home.socket,
    XDG_RUNTIME_DIR: home.root,
    XDG_STATE_HOME: home.root,
  };
}

/** Whether a core is currently listening on the socket. Probes connection only without sending commands (`hc server status` would auto-start a core). */
export function coreListening(socket: string): Promise<boolean> {
  if (!existsSync(socket)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const probe = connect(socket);
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
}

/** Start the shared dev core if not running; returns whether this call started it. */
export async function ensureSharedCore(home: DevHome): Promise<boolean> {
  if (await coreListening(home.socket)) return false;
  mkdirSync(join(home.root, "herdr-core"), { recursive: true, mode: 0o700 });
  // hc detaches into its own process group so Ctrl+C on this instance does not kill it.
  await run("hc", ["server", "start", "--json"], { env: sharedCoreEnvironment(home) });
  if (!(await coreListening(home.socket)))
    throw new Error(`Shared dev core failed to start: ${home.socket}`);
  return true;
}

/** Stop the shared dev core; returns false if it was not running. */
export async function stopSharedCore(home: DevHome): Promise<boolean> {
  if (!(await coreListening(home.socket))) return false;
  await run("hc", ["server", "stop", "--json"], { env: sharedCoreEnvironment(home) });
  return true;
}

/** PID and version of the shared dev core (queried only when already running so it does not auto-start). */
export async function sharedCoreStatus(
  home: DevHome,
): Promise<{ pid: number; version: string } | undefined> {
  if (!(await coreListening(home.socket))) return undefined;
  const { stdout } = await run("hc", ["server", "status", "--json"], {
    env: sharedCoreEnvironment(home),
  });
  return readServerStatus(stdout);
}

/** Two fields from `hc server status --json` used by dev entrypoints; other fields are ignored. */
const serverStatusSchema = z.object({ pid: z.number().int().positive(), version: z.string() });

/** Parse `hc server status --json` output (external input): returns undefined if not JSON or missing pid / version. */
export function readServerStatus(stdout: string): { pid: number; version: string } | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const status = serverStatusSchema.safeParse(raw);
  return status.success ? { pid: status.data.pid, version: status.data.version } : undefined;
}

const ISOLATED_CORE_SCRIPT = join(repositoryRoot, "tooling/accept/isolated-core.sh");

/**
 * `--isolated`: start a one-off isolated core and return its root and socket, attaching a detached watchdog
 * that runs `isolated-core.sh down` after `owner` exits. Cleanup is not done in this process's exit handler
 * because pnpm terminates child processes directly on Ctrl+C before async cleanup can run; this also cleans up on SIGKILL.
 */
export async function startIsolatedCore(
  owner: number = process.pid,
): Promise<{ root: string; socket: string }> {
  const env = scrubCoreEnvironment(process.env);
  const { stdout } = await run("bash", [ISOLATED_CORE_SCRIPT, "up"], { cwd: repositoryRoot, env });
  const root = stdout.trim();
  const socket = /^export HC_SOCKET="(.+)"$/m.exec(readFileSync(join(root, "env.sh"), "utf8"))?.[1];
  if (!socket) throw new Error(`HC_SOCKET not found in isolated core env.sh: ${root}`);
  const watchdog = spawn(
    "bash",
    [
      "-c",
      'while kill -0 "$1" 2>/dev/null; do sleep 0.5; done; exec bash "$2" down "$3"',
      "sigo-dev-isolated-core",
      String(owner),
      ISOLATED_CORE_SCRIPT,
      root,
    ],
    { cwd: repositoryRoot, env, detached: true, stdio: "ignore" },
  );
  watchdog.unref();
  return { root, socket };
}
