import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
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
import { readEnvLocal } from "./dev-environment.ts";
import { loadOrCreateDevSecret } from "./dev-secret.ts";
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
  let parsed;
  try {
    parsed = parseDevArguments(process.argv.slice(2));
  } catch (error: unknown) {
    if (!(error instanceof DevUsageError)) throw error;
    console.error(`${error.message}\n\n${DEV_USAGE}`);
    return 2;
  }
  const home = devHome();
  const instance = basename(repositoryRoot);
  // Agent mode (SIGO-538): SIGO_TOKEN comes from the shell or this worktree's .env.local and is handed to Electron only.
  const agentEnv = parsed.agent ? readEnvLocal(repositoryRoot, process.env) : undefined;
  const agentToken = agentEnv?.["SIGO_TOKEN"]?.trim();
  if (agentEnv && !agentToken) {
    console.error(
      "ERROR --agent needs SIGO_TOKEN (a personal access token) in the environment or .env.local.",
    );
    return 2;
  }
  const branch = currentBranch();
  // State directory inside the worktree (`.scratch/` is gitignored): Access, Inbox markers, and local credentials are isolated per instance.
  const stateDirectory = join(repositoryRoot, ".scratch/dev/state");
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });

  // Desktop runs the built main-process bundle (which also runs `//#proto:gen` via turbo); browser-only `pnpm dev` ensures generated TS proto schemas are fresh directly.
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
    const vitePort = await freePort(5173);
    const pageOrigins = [`http://127.0.0.1:${vitePort}`, `http://localhost:${vitePort}`];
    const hostDaemon = new DevHostDaemon(
      {
        stateDirectory,
        coreSocket: core.socket,
        port: 0,
        pageOrigins,
        localSecret: loadOrCreateDevSecret(stateDirectory),
        webAssets: join(repositoryRoot, "apps/web/dist"),
      },
      // Agent mode: each worktree is its own computer in "My computers", named after the worktree.
      { computerName: parsed.agent ? instance : undefined },
    );
    cleanups.push(() => hostDaemon.stop());
    const ready = await hostDaemon.start();
    const hostDaemonOrigin = `http://127.0.0.1:${ready.port}`;

    const vite = await startViteDev({
      port: vitePort,
      hostDaemonOrigin,
      environmentId: loadEnvironmentId(stateDirectory),
      instance,
      branch,
    });
    cleanups.push(() => vite.close());

    const page = `http://127.0.0.1:${vitePort}/`;
    // Desktop window: connects to this instance's Host daemon and loads the page from this instance's Vite; closing the app leaves the browser and dev server running.
    const desktop = parsed.desktop
      ? startDevDesktop({
          ...(agentEnv && agentToken && { agent: { token: agentToken }, env: agentEnv }),
          webOrigin: `http://127.0.0.1:${vitePort}`,
          stateDirectory,
          userData: join(repositoryRoot, ".scratch/dev/electron"),
          coreSocket: core.socket,
          onExit: (code) => {
            // Agent mode: Desktop exiting (e.g. a rejected token) ends this instance with the same status.
            if (parsed.agent && !cleaning) {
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
        companionPort: ready.port,
        core: { kind: core.kind, socket: core.socket },
        startedAt: Date.now(),
      }),
    );

    // Local owner: forward the single-use token issued by Host daemon onto the Vite URL so the page exchanges it for this instance's cookie.
    const token = new URL(ready.localWorkbenchUrl).searchParams.get("token") ?? "";
    const entry = new URL(page);
    entry.searchParams.set("token", token);
    console.log(`
Sigo dev instance ${instance} (branch ${branch})
  Page        ${page}
  Core        ${core.label}: ${core.socket}
  Host daemon   ${hostDaemonOrigin} (state dir ${stateDirectory})${desktop ? `\n  Desktop     Electron pid ${desktop.pid} (loads Vite above, uses same Host daemon)` : ""}
  Local owner ${entry.href} (single-use, valid for 5 min)

Edits under apps/web hot-reload; edits under Host daemon / contexts / packages restart Host daemon automatically. Press Ctrl+C to stop this instance.
`);
    if (parsed.open) openInBrowser(entry.href);
    return await new Promise<number>(() => undefined);
  } catch (error: unknown) {
    await cleanup();
    throw error;
  }
}

process.exitCode = await main();
