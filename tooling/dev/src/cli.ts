import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { loadEnvironmentId } from "@sigo/environment/server";

import { DEV_USAGE, DevUsageError, parseDevArguments, type CoreChoice } from "./arguments.ts";
import {
  coreListening,
  dailyCoreSocket,
  devHome,
  ensureSharedCore,
  startIsolatedCore,
  type DevHome,
} from "./dev-core.ts";
import { buildDesktop, startDevDesktop } from "./dev-desktop.ts";
import { devStateDirectory, readEnvLocal } from "./dev-environment.ts";
import { DevHostDaemon, ensureProtoGenerated } from "./host-daemon-supervisor.ts";
import { registerInstance } from "./instances.ts";
import { startViteDev } from "./vite-dev.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// `pnpm dev` (SIGO-161): connects to a core (daily core by default), starts this worktree's Host daemon (auto-restarts on source edits) and Vite (HMR),
// and opens the browser as the Local owner. Ctrl+C cleans up only processes started by this instance; neither the daily core nor the shared dev core is stopped.

/** Probe a port on loopback; closes and returns the bound port if available, or undefined if already in use. */
function tryPort(port: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(undefined));
    probe.listen(port, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address ? address.port : undefined));
    });
  });
}

/** Find the first available loopback port starting from preferred; falls back to an OS-assigned port if all are taken. */
async function freePort(preferred: number): Promise<number> {
  for (let port = preferred; port < preferred + 100; port++) {
    const free = await tryPort(port);
    if (free) return free;
  }
  const any = await tryPort(0);
  if (!any) throw new Error("Unable to find a free port.");
  return any;
}

function currentBranch(): string {
  try {
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    }).trim();
  } catch {
    // Not a git checkout: does not affect the dev entrypoint.
    return "unknown";
  }
}

function openInBrowser(url: string): void {
  const [command, ...args] = process.platform === "darwin" ? ["open", url] : ["xdg-open", url];
  if (!command) return;
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}

interface ConnectedCore {
  kind: CoreChoice["kind"];
  socket: string;
  label: string;
}

async function connectCore(choice: CoreChoice, home: DevHome): Promise<ConnectedCore> {
  switch (choice.kind) {
    case "daily": {
      const socket = dailyCoreSocket();
      if (!(await coreListening(socket)))
        throw new DevUsageError(
          `Daily core is not running: ${socket}\nStart herdr first, or pass --dev-core to use the shared dev core.`,
        );
      return { kind: "daily", socket, label: "daily core (real data, left running on exit)" };
    }
    case "shared": {
      const started = await ensureSharedCore(home);
      return {
        kind: "shared",
        socket: home.socket,
        label: `shared dev core (${started ? "started" : "already running"})`,
      };
    }
    case "isolated": {
      const isolated = await startIsolatedCore();
      return {
        kind: "isolated",
        socket: isolated.socket,
        // Watchdog attached by startIsolatedCore stops and deletes this core when the process exits.
        label: "isolated core for this instance (removed on exit)",
      };
    }
    case "explicit":
      if (!existsSync(choice.socket))
        throw new DevUsageError(`Core socket does not exist: ${choice.socket}`);
      return {
        kind: "explicit",
        socket: choice.socket,
        label: "explicit core (left running on exit)",
      };
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(DEV_USAGE);
    return 0;
  }
  let parsed;
  try {
    parsed = parseDevArguments(args);
  } catch (error: unknown) {
    if (!(error instanceof DevUsageError)) throw error;
    console.error(`${error.message}\n\n${DEV_USAGE}`);
    return 2;
  }
  const home = devHome();
  const instance = basename(repositoryRoot);
  const signedOut = parsed.login === "none";
  const agentEnv =
    parsed.agent || parsed.login === "pat" ? readEnvLocal(repositoryRoot, process.env) : undefined;
  // Only the Desktop launch receives this credential, including when it came from the shell.
  delete process.env["SIGO_TOKEN"];
  const agentToken = agentEnv?.["SIGO_TOKEN"]?.trim();
  if (agentEnv && !agentToken) {
    console.error(
      `ERROR ${parsed.agent ? "--agent" : "--login"} needs SIGO_TOKEN (a personal access token) in the environment or .env.local.`,
    );
    return 2;
  }
  const branch = currentBranch();
  if (parsed.desktop) buildDesktop();
  else ensureProtoGenerated();
  const core = await connectCore(parsed.core, home);
  const cleanups: (() => Promise<void> | void)[] = [];
  let cleaning: Promise<void> | undefined;
  const cleanup = () =>
    (cleaning ??= (async () => {
      for (const step of cleanups.toReversed()) {
        try {
          await step();
        } catch (error: unknown) {
          console.error(error);
        }
      }
    })());
  const exitAfterCleanup = () => void cleanup().then(() => process.exit(0));
  process.once("SIGINT", exitAfterCleanup);
  process.once("SIGTERM", exitAfterCleanup);
  process.once("SIGHUP", exitAfterCleanup);

  try {
    const stateDirectory = signedOut
      ? mkdtempSync(join(tmpdir(), "sigo-dev-"))
      : devStateDirectory(repositoryRoot, parsed.login === "pat" ? "login" : "default");
    if (signedOut) cleanups.push(() => rmSync(stateDirectory, { recursive: true, force: true }));
    else mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });

    const vitePort = await freePort(5173);
    const hostDaemon = new DevHostDaemon(
      {
        stateDirectory,
        coreSocket: core.socket,
      },
      { computerName: agentEnv ? instance : undefined },
    );
    cleanups.push(() => hostDaemon.stop());
    const ready = await hostDaemon.start();

    const vite = await startViteDev({
      port: vitePort,
      environmentId: loadEnvironmentId(stateDirectory),
      instance,
      branch,
    });
    cleanups.push(() => vite.close());

    const page = `http://127.0.0.1:${vitePort}/`;
    // Desktop window: connects to this instance's Host daemon over Unix socket and loads Web surfaces from Vite.
    const desktop = parsed.desktop
      ? startDevDesktop({
          ...(agentEnv && agentToken && { agent: { token: agentToken }, env: agentEnv }),
          signedOut,
          webOrigin: `http://127.0.0.1:${vitePort}`,
          stateDirectory,
          userData:
            signedOut || parsed.login === "pat"
              ? join(stateDirectory, "desktop")
              : join(repositoryRoot, ".scratch/dev/desktop"),
          coreSocket: core.socket,
          onExit: (code) => {
            // Explicit login modes and agent mode end when the Desktop window closes.
            if ((agentEnv || signedOut) && !cleaning) {
              void cleanup().then(() => process.exit(code ?? 1));
              return;
            }
            // Do not print a message when this instance itself closes the desktop window during teardown.
            if (!cleaning)
              console.log(
                `Desktop window exited (${code ?? "signal"}); dev server is still running.`,
              );
          },
        })
      : undefined;
    if (desktop) cleanups.push(() => desktop.stop());
    cleanups.push(
      registerInstance(home, {
        pid: process.pid,
        name: instance,
        branch,
        worktree: repositoryRoot,
        page,
        companionPort: 0,
        core: { kind: core.kind, socket: core.socket },
        startedAt: Date.now(),
      }),
    );

    console.log(`
Sigo dev instance ${instance} (branch ${branch})
  Page        ${page}
  Core        ${core.label}: ${core.socket}
  Host daemon ${ready.socket} (state dir ${stateDirectory})${desktop ? `\n  Desktop     NSH Desktop pid ${desktop.pid} (loads Web surfaces from Vite above, connects via daemon.sock)` : ""}

Edits under apps/web hot-reload; edits under crates/ or proto/ restart Host daemon automatically. Press Ctrl+C to stop this instance.
`);
    if (parsed.open) openInBrowser(page);
    return await new Promise<number>(() => undefined);
  } catch (error: unknown) {
    await cleanup();
    throw error;
  }
}

process.exitCode = await main();
