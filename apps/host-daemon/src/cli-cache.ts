import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

export { completionReceiptRevoked } from "./workspace-replica-read-only.ts";

export const maxCachedNames = 1_000;
const maxBytes = 2 * 1024 * 1024;
const timestamp = z.number().int().min(0).max(8.64e15);
export const cachedName: z.ZodString = z.string().min(1).max(512);
export const cachedAgentsSchema: z.ZodType<{
  observedAt: number;
  agents: { name: string; needsYou: boolean }[];
}> = z.strictObject({
  observedAt: timestamp,
  agents: z.array(z.strictObject({ name: cachedName, needsYou: z.boolean() })).max(maxCachedNames),
});
export const localAgentCacheFile = "local-agents.json";

function cacheDirectory(state: string, create: boolean): string | undefined {
  const directory = join(state, "cli-cache");
  if (create) {
    mkdirSync(state, { mode: 0o700, recursive: true });
    mkdirSync(directory, { mode: 0o700, recursive: true });
  }
  if (
    [state, directory].every((path) => {
      const info = lstatSync(path, { throwIfNoEntry: false });
      return info?.isDirectory() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
    })
  )
    return directory;
}

export function readCliCache<T>(state: string, file: string, schema: z.ZodType<T>): T | undefined {
  try {
    const directory = cacheDirectory(state, false);
    if (!directory) return;
    const fd = openSync(
      join(directory, file),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = fstatSync(fd);
      if (
        !info.isFile() ||
        info.uid !== process.getuid?.() ||
        (info.mode & 0o077) !== 0 ||
        info.size > maxBytes
      )
        return;
      const bytes = Buffer.alloc(info.size + 1);
      const size = readSync(fd, bytes);
      if (size !== info.size) return;
      return schema.safeParse(JSON.parse(bytes.toString("utf8", 0, size))).data;
    } finally {
      closeSync(fd);
    }
  } catch {
    // A missing, incomplete, or inaccessible snapshot is an empty cache.
  }
}

export function writeCliCache(state: string, file: string, value: unknown): void {
  const directory = cacheDirectory(state, true);
  if (!directory) throw new Error("CLI cache directory is not private.");
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maxBytes) return;
  const temporary = join(directory, randomUUID());
  try {
    writeFileSync(temporary, text, { flag: "wx", mode: 0o600 });
    renameSync(temporary, join(directory, file));
  } finally {
    unlinkIfPresent(temporary);
  }
}

function unlinkIfPresent(path: string) {
  try {
    unlinkSync(path);
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

export function removeCliCache(state: string, file: string): void {
  const directory = cacheDirectory(state, false);
  if (directory) unlinkIfPresent(join(directory, file));
}
