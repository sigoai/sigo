import { lstat, mkdir, mkdtemp, readlink, rm, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { missing } from "./daemon-registration.ts";
import { runtimeStore } from "./runtime-store.ts";

export async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  });
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0)
    throw new Error("The Sigo runtime directory must be private to this user.");
}

export async function readSymlinkTarget(path: string): Promise<string | undefined> {
  try {
    return await readlink(path);
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

async function claimStore(lock: DatabaseSync): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      lock.exec("BEGIN IMMEDIATE");
      return;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("errcode" in error) ||
        typeof error.errcode !== "number" ||
        ![5, 6].includes(error.errcode & 0xff)
      )
        throw error;
      if (Date.now() >= deadline)
        throw new Error("Another Sigo runtime update is still running.", { cause: error });
      await delay(100);
    }
  }
}

/** Acquire exclusive access to the user's runtime store, clean abandoned scratch, and run `run`. */
export async function withRuntimeStore<T>(
  home: string,
  run: (root: string, versions: string, scratch: string) => Promise<T>,
): Promise<T> {
  const root = runtimeStore(home);
  const versions = join(root, "versions");
  for (const path of [dirname(root), root, versions]) await privateDirectory(path);
  using lock = new DatabaseSync(join(root, "update.lock"));
  lock.exec("PRAGMA busy_timeout = 0");
  await claimStore(lock);
  const pending = join(root, "pending");
  const abandoned = await readSymlinkTarget(pending);
  if (abandoned !== undefined) {
    await unlink(pending);
    if (/^\.update-[A-Za-z0-9]+$/.test(abandoned))
      await rm(join(root, abandoned), { recursive: true, force: true });
  }
  const scratch = await mkdtemp(join(root, ".update-"));
  try {
    return await run(root, versions, scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
