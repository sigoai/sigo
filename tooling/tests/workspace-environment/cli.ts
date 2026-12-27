// `pnpm dev:workspace`: runs one Workspace environment in this terminal. How to use it: `.agents/skills/run-workspaces`.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { repositoryRoot } from "../../dev/src/workspace-sources.ts";
import { requireCurrentArtifacts } from "../../harness/artifacts.ts";
import {
  parseWorkspaceArguments,
  WORKSPACE_USAGE,
  WorkspaceUsageError,
  type WorkspaceArguments,
} from "./arguments.ts";
import type { WorkspaceDataResult } from "./data.ts";
import {
  startWorkspaceEnvironment,
  type ServiceUpdate,
  type WorkspaceEnvironment,
} from "./environment.ts";

const SERVICE_PORT = 8798;
const WEB_PORT = 5183;

function readArguments(): WorkspaceArguments {
  try {
    return parseWorkspaceArguments(process.argv.slice(2));
  } catch (error: unknown) {
    if (!(error instanceof WorkspaceUsageError)) throw error;
    console.error(`${error.message}\n\n${WORKSPACE_USAGE}`);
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
      `pnpm dev:workspace already runs in this worktree (pid ${owner}). Use it, stop it, or start another one with --isolated. If that process is something else, delete ${path}.`,
    );
    process.exit(1);
  }
  writeFileSync(path, String(process.pid));
  process.once("exit", () => rmSync(path, { force: true }));
}

function reportServiceUpdate(update: ServiceUpdate) {
  if ("error" in update)
    console.error(
      `[dev] ${update.file} changed, but the Service could not be rebuilt. Fix the error and save again.`,
      update.error,
    );
  else console.log(`[dev] ${update.file} changed; Service restarted in ${update.milliseconds} ms.`);
}

async function startIsolated(options: WorkspaceArguments) {
  await requireCurrentArtifacts(["web", "workers"]);
  const root = mkdtempSync(join(tmpdir(), "sigo-workspace-"));
  process.once("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  return startWorkspaceEnvironment({
    code: { from: "build" },
    directory: join(root, "data"),
    data: options.data ?? "demo",
  });
}

function startPersistent(options: WorkspaceArguments, state: string, directory: string) {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  lock(join(state, "pid"));
  if (options.reset) {
    rmSync(directory, { recursive: true, force: true });
    console.log(`[dev] Deleted ${directory}`);
  }
  return startWorkspaceEnvironment({
    code: {
      from: "sources",
      cache: state,
      webPort: WEB_PORT,
      servicePort: SERVICE_PORT,
      onServiceUpdate: reportServiceUpdate,
    },
    directory,
    data: options.data ?? "demo",
  });
}

/** Tells what became of the data; returns the word for the READY line. */
function reportData(result: WorkspaceDataResult, { data, isolated }: WorkspaceArguments): string {
  if (result.state === "created") return result.data;
  if (result.state === "kept") {
    if (data)
      console.log(
        `[dev] Ignored --data ${data}: this worktree already has data. Add --reset to delete it and start with ${data} data.`,
      );
    return "kept";
  }
  console.error(
    `[dev] Could not write the ${result.data} data, so the Service starts empty. Fix the error, then ${isolated ? "start again" : "run again with --reset"}.`,
    result.error,
  );
  return "empty";
}

function openBrowser(page: string) {
  spawn(process.platform === "darwin" ? "open" : "xdg-open", [page], {
    stdio: "ignore",
    detached: true,
  })
    .on("error", () => undefined)
    .unref();
}

const options = readArguments();
if (options.help) {
  console.log(WORKSPACE_USAGE);
  process.exit(0);
}

let environment: WorkspaceEnvironment | undefined;
async function stop() {
  await environment?.dispose().catch((error: unknown) => console.error(error));
  process.exit(0);
}
// Miniflare ends the process itself on SIGINT and SIGTERM, before `dispose` can finish. It stops its Workers first, and
// the `exit` listeners above remove the lock and the temporary data, so nothing stays behind either way.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.once(signal, () => void stop());

try {
  const state = join(repositoryRoot, ".scratch/dev/workspace");
  const directory = join(state, "data");
  environment = await (options.isolated
    ? startIsolated(options)
    : startPersistent(options, state, directory));
  const data = reportData(environment.data, options);
  console.log(`
READY web=${environment.page} service=${environment.service.origin.origin} data=${data} pid=${process.pid}
  Sign in   Continue with GitHub (fake account Ada Lovelace, always approved)
  Data      ${options.isolated ? "temporary, deleted on exit" : `${directory} (kept between runs; --reset deletes it)`}
  Code      ${options.isolated ? "built; build again and restart after edits" : "Web edits hot-reload; Worker, context, and migration edits restart the Service"}

Press Ctrl+C to stop.
`);
  if (options.open) openBrowser(environment.page);
} catch (error: unknown) {
  console.error(error instanceof Error && options.isolated ? error.message : error);
  process.exit(1);
}
