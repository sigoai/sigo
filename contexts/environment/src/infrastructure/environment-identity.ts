import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { assertPrivateStateDirectory } from "@sigo/sqlite-store";

import { computerNameOverrideSchema, normalizeComputerName } from "../contract.ts";

interface EnvironmentStateCacheEntry {
  environmentId?: string | undefined;
  hasCoreSelection: boolean;
  coreSelection?: string | undefined;
}

const stateCache = new Map<string, EnvironmentStateCacheEntry>();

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

/**
 * Name of this Computer: a valid SIGO_COMPUTER_NAME (`pnpm dev:desktop --agent` names each worktree's computer after the
 * worktree; see computerNameOverrideSchema), otherwise the hostname. The variable is set when the process is spawned, never
 * by mutating process.env at runtime. Shared source for Account linking, adding a mobile device, and sidebar Computer groups.
 */
export function environmentName(env: NodeJS.ProcessEnv = process.env): string {
  const override = computerNameOverrideSchema.safeParse(env["SIGO_COMPUTER_NAME"]);
  return override.success ? override.data : normalizeComputerName(hostname());
}
