import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { AGENT_MODE_DEFAULT_SERVICE } from "@sigo/accounts/contract";

import { scrubCoreEnvironment } from "./dev-core.ts";
import { withoutToken } from "./dev-environment.ts";
import { resolveDevSigningIdentity } from "./dev-signing.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// `pnpm dev:desktop`: launch the native NSH Desktop app (`apps/desktop`) on top of `pnpm dev`.
// The app connects directly to this instance's Host daemon over the local Unix socket (`SIGO_STATE_DIR`)
// and loads Web surfaces from this instance's Vite dev server (`SIGO_DEV_WEB_ORIGIN`) without spawning a
// second Host daemon. Cleanup relies on a watchdog because Ctrl+C kills the pnpm child directly.

const DESKTOP = join(repositoryRoot, "apps/desktop");
const NSH_CLI = join(DESKTOP, "scripts/nsh-cli.mjs");
/** Time to wait for a graceful desktop window exit before force killing. */
const STOP_TIMEOUT_MS = 3_000;

/**
 * Type-check and prepare the NSH Desktop shell and its workspace dependencies before launch.
 */
export function buildDesktop(): void {
  execFileSync("pnpm", ["--filter", "@sigo/desktop", "check"], {
    cwd: repositoryRoot,
    stdio: "inherit",
  });
}

export interface DevDesktopOptions {
  /** Vite origin for Web surfaces in this dev instance. */
  webOrigin: string;
  /** Host daemon state directory for this instance (Desktop connects via `daemon.sock`). */
  stateDirectory: string;
  /** Desktop data directory for this instance: keeps local state isolated per worktree. */
  userData: string;
  /** Connected core socket (shown in Desktop connection logs). */
  coreSocket: string;
  /** Watched process: terminate this Desktop instance when it exits. */
  owner?: number;
  /** Agent mode (SIGO-538): the token handed to Desktop only; Desktop is launched with `--agent`. */
  agent?: { token: string } | undefined;
  /** Start with an in-memory Keychain in the debug host. */
  signedOut?: boolean;
  /** Base environment for Desktop (agent mode adds `.env.local` values); defaults to this process's environment. */
  env?: NodeJS.ProcessEnv | undefined;
  /** Called when Desktop exits on its own (app closed). */
  onExit?: (code: number | null) => void;
}

export interface DevDesktop {
  readonly pid: number;
  /** Stop the Desktop process launched here; no-op if already exited. */
  stop(): Promise<void>;
}

/**
 * Arguments passed to `node apps/desktop/scripts/nsh-cli.mjs`: `run`, a stable signing identity when
 * there is one, plus `-- --agent` in agent mode.
 */
export function devDesktopArguments(
  scriptPath: string,
  options: Pick<DevDesktopOptions, "agent"> & { signingIdentity?: string | undefined },
): string[] {
  return [
    scriptPath,
    "run",
    ...(options.signingIdentity ? ["--sign", options.signingIdentity] : []),
    ...(options.agent ? ["--", "--agent"] : []),
  ];
}

/** Desktop environment: scrub inherited core / state-dir variables, then point explicitly at this instance. */
export function devDesktopEnvironment(
  options: Pick<
    DevDesktopOptions,
    "webOrigin" | "stateDirectory" | "userData" | "coreSocket" | "agent" | "signedOut"
  >,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const { SIGO_DEV_KEYCHAIN: _keychain, ...scrubbed } = withoutToken(scrubCoreEnvironment(env));
  const service = options.agent
    ? scrubbed["SIGO_SERVICE_ORIGIN"] || AGENT_MODE_DEFAULT_SERVICE
    : scrubbed["SIGO_SERVICE_ORIGIN"] ||
      scrubbed["VITE_SIGO_OFFICIAL_SERVICE"] ||
      "https://api.sigo.sh";
  return {
    ...scrubbed,
    ...(options.agent && { SIGO_TOKEN: options.agent.token }),
    ...(!options.signedOut && { SIGO_DEV_KEYCHAIN: "system" }),
    HC_SOCKET: options.coreSocket,
    SIGO_SERVICE_ORIGIN: service,
    SIGO_STATE_DIR: options.stateDirectory,
    SIGO_DEV_WEB_ORIGIN: options.webOrigin,
    SIGO_DEV_USER_DATA: options.userData,
  };
}

/** Signal the child's own process group (created by `detached`), falling back to the direct PID. */
function signalDesktop(pid: number, signal: NodeJS.Signals): void {
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch (error: unknown) {
      // ESRCH: the group already exited; fall through to the direct PID in case the child was not its leader.
      if (error instanceof Error && "code" in error && error.code !== "ESRCH") return;
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Already exited.
  }
}

/** Start this instance's NSH Desktop app with a detached watchdog that terminates it when owner exits. */
export function startDevDesktop(options: DevDesktopOptions): DevDesktop {
  mkdirSync(options.userData, { recursive: true, mode: 0o700 });
  const env = options.env ?? process.env;
  // A signed-out Desktop never opens the Keychain, so its signature does not matter.
  const signingIdentity = options.signedOut ? undefined : resolveDevSigningIdentity(env);
  if (!options.signedOut && !signingIdentity) {
    console.warn(
      "[dev] No Apple Development certificate found: macOS asks for Keychain access again after each native rebuild. Create one in Xcode > Settings > Accounts, or use --no-login.",
    );
  }
  const child: ChildProcess = spawn(
    process.execPath,
    devDesktopArguments(NSH_CLI, { agent: options.agent, signingIdentity }),
    {
      cwd: DESKTOP,
      env: devDesktopEnvironment(options, env),
      detached: process.platform !== "win32",
      stdio: "inherit",
    },
  );
  const pid = child.pid;
  if (pid === undefined) throw new Error("NSH Desktop failed to start.");
  let exited = false;
  const exit = new Promise<void>((resolve) =>
    child.once("exit", (code) => {
      exited = true;
      options.onExit?.(code);
      resolve();
    }),
  );
  const watchdog = spawn(
    "bash",
    [
      "-c",
      // If Desktop exits first, the watchdog exits too instead of lingering on an old pid.
      // Send SIGTERM first for graceful exit, then force kill after 3 seconds if still alive.
      'while kill -0 "$1" 2>/dev/null && kill -0 "$2" 2>/dev/null; do sleep 0.5; done; kill -TERM -- -"$2" 2>/dev/null || kill -TERM "$2" 2>/dev/null || exit 0; sleep 3; kill -KILL -- -"$2" 2>/dev/null || kill -KILL "$2" 2>/dev/null',
      "sigo-dev-desktop",
      String(options.owner ?? process.pid),
      String(pid),
    ],
    { detached: true, stdio: "ignore" },
  );
  watchdog.unref();
  return {
    pid,
    async stop() {
      if (exited) return;
      signalDesktop(pid, "SIGTERM");
      const force = setTimeout(() => signalDesktop(pid, "SIGKILL"), STOP_TIMEOUT_MS);
      await exit;
      clearTimeout(force);
    },
  };
}
