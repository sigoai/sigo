import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { maybeRunHostWorker } from "@sigo/host-daemon/worker";
import { openBunSqliteStore } from "@sigo/sqlite-store/bun";
import archive from "sigo:workbench" with { type: "file" };

import cli from "../package.json" with { type: "json" };
import { runCli } from "../src/app.ts";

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
if (await maybeRunHostWorker(args, { openBotStore: openBunSqliteStore, version: cli.version }))
  process.exit(0);

process.exitCode = await runCli(args, {
  accountKeychain: Bun.secrets,
  compiledExecutable: process.execPath,
  chatCommand: [process.execPath, "chat"],
  openBotStore: openBunSqliteStore,
  stageWorkbench,
});
