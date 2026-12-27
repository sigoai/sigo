// `pnpm dev:workspace`: the browser app and a local Service for work on Workspaces, Tasks, Projects, Documents, and
// Explainers. No Desktop, Host daemon, core, or Rust build. Vite hot-reloads Web and context sources; edits to Worker
// sources or D1 migrations rebuild and restart the Service on the same data. GitHub sign-in is a fake that always approves.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { parseArgs } from "node:util";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { startService } from "../../apps/server/test/service.ts";
import { ensureProtoGenerated } from "../dev/src/host-daemon-supervisor.ts";
import { startViteDev } from "../dev/src/vite-dev.ts";
import { repositoryRoot } from "../dev/src/workspace-sources.ts";
import { freePort, startGitHubFront } from "./github-front.ts";
import { WorkerBundles } from "./worker-bundles.ts";
import { seedDemoWorkspace } from "./workspace-demo.ts";

const USAGE = `Usage: pnpm dev:workspace [--no-open] [--reset] [--seed]

  --no-open  Print the address without opening a browser
  --reset    Delete this worktree's local Workspace data first
  --seed     Add a demo Workspace with Tasks, Projects, Documents, and Explainers`;

// Browsers key the session and the local replica by Service origin, so the port stays the same between runs when it can.
const SERVICE_PORT = 8798;
const WEB_PORT = 5183;

function readOptions() {
  try {
    return parseArgs({
      options: {
        "no-open": { type: "boolean" },
        reset: { type: "boolean" },
        seed: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    }).values;
  } catch (error: unknown) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    process.exit(2);
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // No such process: its lock is stale.
    return false;
  }
}

/** One instance per worktree: two Services on one data directory would corrupt it. */
function lock(path: string): void {
  let owner = 0;
  try {
    owner = Number(readFileSync(path, "utf8"));
  } catch {
    // No lock file: nothing else runs here.
  }
  if (owner > 0 && isRunning(owner)) {
    console.error(
      `pnpm dev:workspace already runs in this worktree (pid ${owner}). Stop it first, or delete ${path} if that process is something else.`,
    );
    process.exit(1);
  }
  writeFileSync(path, String(process.pid));
  // Miniflare also exits the process on a signal, possibly before `stop` finishes, so release the lock on exit itself.
  process.once("exit", () => rmSync(path, { force: true }));
}

const options = readOptions();
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

const state = join(repositoryRoot, ".scratch/dev/workspace");
const data = join(state, "data");
mkdirSync(state, { recursive: true, mode: 0o700 });

lock(join(state, "pid"));
const cleanups: (() => unknown)[] = [];
let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const cleanup of cleanups.toReversed()) {
    try {
      await cleanup();
    } catch (error: unknown) {
      console.error(error);
    }
  }
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.once(signal, () => void stop(0));

async function start() {
  if (options.reset) {
    rmSync(data, { recursive: true, force: true });
    console.log(`[dev] Deleted ${data}`);
  }
  ensureProtoGenerated();
  const bundleRoot = join(state, "bundles");
  const bundles = new WorkerBundles(repositoryRoot, bundleRoot);
  await bundles.build();

  const github = fakeGitHub();
  const port = await freePort(SERVICE_PORT);
  const target = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  // The page uses this Service when its address has no `?service=`. No Web origin: the Service accepts loopback pages.
  process.env["VITE_SIGO_OFFICIAL_SERVICE"] = origin;
  const [service, vite] = await Promise.all([
    startService({
      origin,
      port: target,
      relayPort: await freePort(),
      webOrigin: null,
      persistRoot: data,
      bundleRoot,
      outbound: github.outbound,
    }),
    startViteDev({
      port: WEB_PORT,
      instance: `${basename(repositoryRoot)} workspace`,
      branch: "local Service",
      cacheDir: join(state, "vite"),
    }),
  ]);
  cleanups.push(
    () => service.dispose(),
    () => vite.close(),
  );
  const front = await startGitHubFront({ port, target, github });
  cleanups.push(() => {
    front.close();
    front.closeAllConnections();
  });

  cleanups.push(
    bundles.watch(async (path) => {
      if (stopping) return;
      const name = relative(repositoryRoot, path);
      const started = Date.now();
      try {
        const changed = await bundles.build();
        if (stopping || (!changed && !path.endsWith(".sql"))) return;
        await service.restart();
        console.log(`[dev] ${name} changed; Service restarted in ${Date.now() - started} ms.`);
      } catch (error: unknown) {
        console.error(
          `[dev] ${name} changed, but the Service could not be rebuilt. Fix the error and save again.`,
          error,
        );
      }
    }),
  );

  if (options.seed) {
    const seeded = await seedDemoWorkspace(service, github, `http://127.0.0.1:${vite.port}`);
    console.log(
      seeded === "created"
        ? "[dev] Added the demo Workspace Acme Payments."
        : "[dev] The demo Workspace Acme Payments already exists; add --reset to start over.",
    );
  }

  const page = `http://127.0.0.1:${vite.port}/`;
  console.log(`
READY web=${page} service=${origin}
  Sign in   Continue with GitHub (fake account, always approved)
  Data      ${data} (kept between runs; --reset deletes it)

Web edits hot-reload; Worker, context, and migration edits restart the Service. Press Ctrl+C to stop.
`);
  if (!options["no-open"]) {
    const opener = process.platform === "darwin" ? "open" : "xdg-open";
    spawn(opener, [page], { stdio: "ignore", detached: true })
      .on("error", () => undefined)
      .unref();
  }
}

try {
  await start();
} catch (error: unknown) {
  console.error(error);
  await stop(1);
}
