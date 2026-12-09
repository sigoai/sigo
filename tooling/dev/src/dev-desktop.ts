import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { scrubCoreEnvironment } from "./dev-core.ts";
import { withoutToken } from "./dev-environment.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// `pnpm dev:desktop` (SIGO-168): launch Electron on top of `pnpm dev`. The window still loads `sigo-local://workbench/`,
// with pages and static files forwarded by the main process to this instance's Vite (HMR), and `/api` connecting as Local owner
// to this instance's already-started Companion -- Desktop acts only as a client without hosting a second Companion
// (the same state directory would be rejected by the single-instance lock).
// Cleanup relies on a watchdog: on Ctrl+C in `pnpm dev`, pnpm kills the node child process directly before exit hooks run.

const DESKTOP = join(repositoryRoot, "apps/desktop");
/** Time to wait for a graceful desktop window exit before force killing. */
const STOP_TIMEOUT_MS = 3_000;

/** Path to the Electron executable from apps/desktop dependencies (default export of the `electron` package). */
function electronBinary(): string {
  const binary: unknown = createRequire(join(DESKTOP, "package.json"))("electron");
  if (typeof binary !== "string") throw new Error("Unable to locate the Electron executable.");
  return binary;
}

/**
 * Build dist for the desktop main process and its dependencies (under 1s on turbo cache hit). Electron runs compiled artifacts:
 * preload must be CommonJS, and the main process resolves utility process and preload via relative artifact paths.
 * `@sigo/web` is skipped because dev mode serves pages from Vite.
 */
export function buildDesktop(): void {
  execFileSync(
    "pnpm",
    [
      "exec",
      "turbo",
      "run",
      "build",
      "--filter=@sigo/desktop...",
      "--filter=!@sigo/web",
      "--output-logs=errors-only",
    ],
    { cwd: repositoryRoot, stdio: "inherit" },
  );
}

export interface DevDesktopOptions {
  /** Vite origin for this instance. */
  webOrigin: string;
  /** Companion state directory for this instance (Desktop reads local credentials from here). */
  stateDirectory: string;
  /** Electron userData for this instance: keeps single-instance lock separate from daily Sigo and other worktree desktops. */
  userData: string;
  /** Connected core socket (shown in Desktop connection logs). */
  coreSocket: string;
  /** Watched process: terminate this Electron instance when it exits. */
  owner?: number;
  /** Agent mode (SIGO-538): the token handed to Electron only; Electron is launched with `--agent`. */
  agent?: { token: string } | undefined;
  /** Base environment for Electron (agent mode adds `.env.local` values); defaults to this process's environment. */
  env?: NodeJS.ProcessEnv | undefined;
  /** Called when Electron exits on its own (app closed). */
  onExit?: (code: number | null) => void;
}

export interface DevDesktop {
  readonly pid: number;
  /** Stop the Electron process launched here; no-op if already exited. */
  stop(): Promise<void>;
}

/** Default Service for agent mode (mirrors `AGENT_DEFAULT_SERVICE` in apps/desktop); SIGO_SERVICE_ORIGIN overrides it. */
const AGENT_SERVICE = "https://api.staging.sigo.sh";

/** Electron arguments: the app directory, plus `--agent` in agent mode. */
export function devDesktopArguments(desktop: string, agent: DevDesktopOptions["agent"]): string[] {
  return agent ? [desktop, "--agent"] : [desktop];
}

/** Electron environment: scrub inherited core / state-dir variables, then point explicitly at this instance. */
export function devDesktopEnvironment(
  options: Pick<
    DevDesktopOptions,
    "webOrigin" | "stateDirectory" | "userData" | "coreSocket" | "agent"
  >,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const scrubbed = withoutToken(scrubCoreEnvironment(env));
  // When inherited, this makes Electron run as Node and fail to open a window.
  delete scrubbed["ELECTRON_RUN_AS_NODE"];
  const service = options.agent
    ? scrubbed["SIGO_SERVICE_ORIGIN"] || AGENT_SERVICE
    : scrubbed["SIGO_SERVICE_ORIGIN"] ||
      scrubbed["VITE_SIGO_OFFICIAL_SERVICE"] ||
      "https://api.sigo.sh";
  return {
    ...scrubbed,
    ...(options.agent && { SIGO_TOKEN: options.agent.token }),
    HC_SOCKET: options.coreSocket,
    SIGO_SERVICE_ORIGIN: service,
    SIGO_STATE_DIR: options.stateDirectory,
    SIGO_DEV_WEB_ORIGIN: options.webOrigin,
    SIGO_DEV_USER_DATA: options.userData,
  };
}

/** Start this instance's desktop window with a detached watchdog that terminates only this Electron process when owner exits. */
export function startDevDesktop(options: DevDesktopOptions): DevDesktop {
  mkdirSync(options.userData, { recursive: true, mode: 0o700 });
  const child: ChildProcess = spawn(electronBinary(), devDesktopArguments(DESKTOP, options.agent), {
    cwd: DESKTOP,
    env: devDesktopEnvironment(options, options.env ?? process.env),
    stdio: "inherit",
  });
  const pid = child.pid;
  if (pid === undefined) throw new Error("Electron failed to start.");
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
      // If Electron exits first, the watchdog exits too instead of lingering on an old pid.
      // Send SIGTERM first for graceful exit, then force kill after 3 seconds if still alive.
      'while kill -0 "$1" 2>/dev/null && kill -0 "$2" 2>/dev/null; do sleep 0.5; done; kill "$2" 2>/dev/null || exit 0; sleep 3; kill -9 "$2" 2>/dev/null',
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
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
      await exit;
      clearTimeout(force);
    },
  };
}
