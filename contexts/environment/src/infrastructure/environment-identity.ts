import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { normalizeComputerName } from "../contract.ts";

interface EnvironmentStateCacheEntry {
  environmentId?: string | undefined;
  hasCoreSelection: boolean;
  coreSelection?: string | undefined;
}

const PRIVATE_DIR_ERROR = "The Sigo state directory must be private (mode 0700).";
const stateCache = new Map<string, EnvironmentStateCacheEntry>();

/** Internal helper shared with `core-source.ts`: verifies mode `0700` whenever touching `environment.sqlite` on disk. */
export function assertPrivateStateDirectory(directory: string): void {
  if ((statSync(resolve(directory)).mode & 0o077) !== 0) {
    throw new Error(PRIVATE_DIR_ERROR);
  }
}

/** Clear cached `environment.sqlite` identity and core selection (all directories when omitted). */
export function resetEnvironmentStateCache(directory?: string): void {
  if (directory === undefined) {
    stateCache.clear();
    return;
  }
  stateCache.delete(resolve(directory));
}

/** Internal helper shared with `core-source.ts`: serves cached core selection directly from process memory with zero fs syscalls. */
export function readCachedCoreSelection(
  directory: string,
): { readonly hit: true; readonly value: string | undefined } | undefined {
  const entry = stateCache.get(resolve(directory));
  if (!entry || !entry.hasCoreSelection) return undefined;
  return { hit: true, value: entry.coreSelection };
}

/** Internal helper shared with `core-source.ts`: write-through updates the in-memory identity and core selection cache. */
export function writeCachedCoreSelection(
  directory: string,
  environmentId: string,
  selection: string | undefined,
): void {
  stateCache.set(resolve(directory), {
    environmentId,
    hasCoreSelection: true,
    coreSelection: selection,
  });
}

export function loadEnvironmentId(directory: string): string {
  const key = resolve(directory);
  const cached = stateCache.get(key);
  if (cached?.environmentId !== undefined) {
    return cached.environmentId;
  }

  mkdirSync(key, { recursive: true, mode: 0o700 });
  assertPrivateStateDirectory(key);
  const dbPath = join(key, "environment.sqlite");
  const database = new DatabaseSync(dbPath);
  let id: string;
  try {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS environment (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT NOT NULL
      );
    `);
    database.prepare("INSERT OR IGNORE INTO environment VALUES (1, ?)").run(randomUUID());
    const loaded = database.prepare("SELECT id FROM environment WHERE singleton = 1").get()?.id;
    if (typeof loaded !== "string") throw new Error("Environment identity unavailable.");
    id = loaded;
  } finally {
    database.close();
  }

  stateCache.set(key, {
    environmentId: id,
    hasCoreSelection: cached?.hasCoreSelection ?? false,
    coreSelection: cached?.coreSelection,
  });
  return id;
}

/** Name of this Computer: hostname. Shared source for Account linking, adding a mobile device, and sidebar Computer groups. */
export function environmentName(): string {
  return normalizeComputerName(hostname());
}
