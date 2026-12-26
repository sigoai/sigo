// Downloads of checksum-pinned build tools into the shared cache, for the Ghostty and Web engine builds.
// Zero third-party npm dependencies, like toolchain.ts.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function ghosttyCacheRoot(): string {
  return join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "sigo");
}

const RETRY_DELAYS_MS = [2_000, 10_000, 30_000];

/** Runs a step that downloads again after a pause, so that a short outage does not fail the build. */
export async function retry<T>(
  action: string,
  run: () => T | Promise<T>,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<T> {
  for (const delay of delays) {
    try {
      return await run();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`Could not ${action}; retrying in ${delay / 1000} s. ${reason}`);
      await sleep(delay);
    }
  }
  return run();
}

async function download(url: string, expected: string, name: string): Promise<Buffer> {
  console.error(`Downloading ${name} from ${url}`);
  const archive = await retry(`download ${name}`, async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
    return Buffer.from(await response.arrayBuffer());
  });
  const actual = sha256(archive);
  if (actual !== expected) {
    throw new Error(
      `${name} archive failed its SHA-256 check: expected ${expected}, got ${actual}.`,
    );
  }
  return archive;
}

export function hasFile(path: string): boolean {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isFile() === true && info.size > 0;
}

function cacheArchive(
  directory: string,
  archive: Buffer,
  name: string,
  ready: (path: string) => boolean,
  stamp?: (path: string) => void,
): void {
  const parent = dirname(directory);
  mkdirSync(parent, { recursive: true });
  const temporary = mkdtempSync(join(parent, ".stage-"));
  const staged = join(temporary, "output");
  try {
    const path = join(temporary, "archive");
    writeFileSync(path, archive);
    mkdirSync(staged);
    execFileSync("tar", ["-xf", path, "--strip-components=1", "-C", staged], { stdio: "inherit" });
    stamp?.(staged);
    if (!ready(staged)) throw new Error(`${name} archive was incomplete after extraction.`);
    try {
      renameSync(staged, directory);
    } catch (error) {
      // A concurrent process may have installed an already verified copy.
      if (ready(directory)) return;
      if (!existsSync(directory)) throw error;
      throw new Error(`Incomplete ${name} cache at ${directory}. Remove it and retry.`, {
        cause: error,
      });
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

/**
 * Download a checksum-pinned archive into the shared cache once and return `directory`. An existing
 * directory that is not `ready` is an error, never silently replaced.
 */
export async function pinnedArchive(options: {
  readonly name: string;
  readonly directory: string;
  readonly url: string;
  readonly sha256: string;
  readonly ready: (path: string) => boolean;
  readonly stamp?: (path: string) => void;
}): Promise<string> {
  const { name, directory, ready } = options;
  if (ready(directory)) return directory;
  if (existsSync(directory))
    throw new Error(`Incomplete ${name} cache at ${directory}. Remove it and retry.`);
  const archive = await download(options.url, options.sha256, name);
  cacheArchive(directory, archive, name, ready, options.stamp);
  return directory;
}
