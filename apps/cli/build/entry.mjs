import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { maybeRunHostWorker } from "@sigo/host-daemon/worker";
import { openBunSqliteStore } from "@sigo/sqlite-store/bun";
import release from "sigo:release";
import shim from "sigo:shim" with { type: "text" };
import archive from "sigo:workbench" with { type: "file" };

import { runCli } from "../src/app.ts";
import { startLocalWorkspaceWorker } from "../src/workspace-replica-worker.ts";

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
const runtime = {
  accountKeychain: Bun.secrets,
  compiledExecutable: process.execPath,
  release: { ...release, shim },
  chatCommand: [process.execPath, "chat"],
  openBotStore: openBunSqliteStore,
  stageWorkbench,
};
if (
  await maybeRunHostWorker(args, {
    openBotStore: runtime.openBotStore,
    version: release.version,
    startReplica: (stateDirectory) => startLocalWorkspaceWorker({ stateDirectory, runtime }),
  })
)
  process.exit(0);

process.exitCode = await runCli(args, runtime);
