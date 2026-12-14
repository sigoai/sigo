import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { INTERNAL_WORKER_ARGUMENT } from "@sigo/host-daemon/worker-argument";
import release from "sigo:release";
import shim from "sigo:shim" with { type: "text" };
import archive from "sigo:workbench" with { type: "file" };

import { cliStateDirectory, runCompletion } from "../src/completion.ts";
import { INTERNAL_CUTOVER_ARGUMENT, INTERNAL_MIGRATE_ARGUMENT } from "../src/internal-arguments.ts";

async function stageWorkbench() {
  const directory = await mkdtemp(join(tmpdir(), "sigo-workbench-"));
  const dispose = () => rm(directory, { recursive: true, force: true });
  try {
    // Serve real files so WebAssets can enforce its realpath confinement checks.
    await new Bun.Archive(Bun.file(archive)).extract(directory);
    return { directory, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

const args = process.argv.slice(2);
if (args[0] === "__complete") {
  await runCompletion(args.slice(1));
} else {
  process.exitCode = await runApplication(args);
}

async function runApplication(args) {
  const { openBunSqliteStore } = await import("@sigo/sqlite-store/bun");
  const runtime = {
    accountKeychain: Bun.secrets,
    compiledExecutable: process.execPath,
    release: { ...release, shim },
    chatCommand: [process.execPath, "chat"],
    openBotStore: openBunSqliteStore,
    stageWorkbench,
  };
  if (args[0] === INTERNAL_MIGRATE_ARGUMENT) {
    const { runInternalMigrationRehearsal } = await import("../src/runtime-migration-rehearsal.ts");
    runInternalMigrationRehearsal(args.slice(1), runtime.openBotStore);
    process.exit(0);
  }
  if (args[0] === INTERNAL_CUTOVER_ARGUMENT) {
    const { runInternalRuntimeCutover } = await import("../src/update-command.ts");
    await runInternalRuntimeCutover(args.slice(1), {
      stateDirectory: cliStateDirectory(),
      runtime,
    });
    process.exit(0);
  }
  if (args[0] === INTERNAL_WORKER_ARGUMENT) {
    const { maybeRunHostWorker } = await import("@sigo/host-daemon/worker");
    await maybeRunHostWorker(args, {
      openBotStore: runtime.openBotStore,
      version: release.version,
      async startReplica(stateDirectory) {
        const { startLocalWorkspaceWorker } = await import("../src/workspace-replica-worker.ts");
        return startLocalWorkspaceWorker({ stateDirectory, runtime });
      },
    });
    process.exit(0);
  }
  const { runCli } = await import("../src/app.ts");
  return runCli(args, runtime);
}
