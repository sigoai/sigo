import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openBunSqliteStore } from "@sigo/sqlite-store/bun";
import archive from "sigo:workbench" with { type: "file" };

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

process.exitCode = await runCli(process.argv.slice(2), {
  accountKeychain: Bun.secrets,
  compiledExecutable: process.execPath,
  chatCommand: [process.execPath, "chat"],
  openBotStore: openBunSqliteStore,
  stageWorkbench,
});
