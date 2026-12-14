import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openSqliteReader } from "@sigo/sqlite-store";
import { z } from "zod";

/** Persisted SQLite stores rehearsed on a disposable copy before activating a candidate release (ADR-0068). */
const REHEARSED_SQLITE_STORES = [
  "environment.sqlite",
  "access.sqlite",
  "notifications.sqlite",
  "bots.sqlite",
  "workspace-replica.sqlite",
] as const;

const REHEARSED_STATE_FILES = ["account-link.json", "local-owner.key"] as const;

const DEFAULT_PROGRESS_THRESHOLD_MS = 2_000;

const quickCheckRowSchema = z.object({
  quick_check: z.string(),
});

export interface MigrationRehearsalOptions {
  readonly stateDirectory: string;
  readonly now?: () => number;
  readonly progressThresholdMs?: number;
  readonly onProgress?: (message: string) => void;
  /** Optional candidate migration step executed against the isolated state copy. */
  readonly runCandidateMigration?: (copyDirectory: string) => Promise<void>;
}

export interface MigrationRehearsalResult {
  readonly durationMs: number;
  readonly checkedStores: readonly string[];
}

function verifySqliteStoreCopy(path: string, name: string): void {
  using reader = openSqliteReader(path);
  const raw = reader.prepare("PRAGMA quick_check(1)").get();
  const parsed = quickCheckRowSchema.safeParse(raw);
  if (!parsed.success || parsed.data.quick_check !== "ok") {
    throw new Error(`Store migration rehearsal failed integrity check for ${name}.`);
  }
}

async function copyIfPresent(source: string, destination: string): Promise<boolean> {
  if (!existsSync(source)) return false;
  await copyFile(source, destination);
  return true;
}

/**
 * Rehearse persistent store migrations on an isolated copy of the state directory before activating
 * a candidate release (ADR-0067, ADR-0068). Times migration separately and reports progress whenever
 * rehearsal exceeds two seconds.
 */
export async function rehearseStoreMigrationsOnCopy(
  options: MigrationRehearsalOptions,
): Promise<MigrationRehearsalResult> {
  const now = options.now ?? (() => Date.now());
  const thresholdMs = options.progressThresholdMs ?? DEFAULT_PROGRESS_THRESHOLD_MS;
  const copyDir = await mkdtemp(join(tmpdir(), "sigo-migration-rehearsal-"));
  const checkedStores: string[] = [];

  try {
    const presentStores: string[] = [];
    for (const store of REHEARSED_SQLITE_STORES) {
      const copied = await copyIfPresent(join(options.stateDirectory, store), join(copyDir, store));
      if (!copied) continue;
      presentStores.push(store);
      await copyIfPresent(
        join(options.stateDirectory, `${store}-wal`),
        join(copyDir, `${store}-wal`),
      );
      await copyIfPresent(
        join(options.stateDirectory, `${store}-shm`),
        join(copyDir, `${store}-shm`),
      );
    }
    for (const file of REHEARSED_STATE_FILES) {
      await copyIfPresent(join(options.stateDirectory, file), join(copyDir, file));
    }

    const startedAt = now();
    let reportedSlowProgress = false;
    const progressTimer =
      options.onProgress &&
      setTimeout(() => {
        reportedSlowProgress = true;
        options.onProgress?.("Migrating local Sigo stores before upgrade...");
      }, thresholdMs);
    progressTimer?.unref();

    try {
      for (const store of presentStores) {
        verifySqliteStoreCopy(join(copyDir, store), store);
        checkedStores.push(store);
      }
      if (options.runCandidateMigration) {
        await options.runCandidateMigration(copyDir);
        for (const store of presentStores) {
          verifySqliteStoreCopy(join(copyDir, store), store);
        }
      }
    } finally {
      clearTimeout(progressTimer);
    }

    const durationMs = Math.max(0, now() - startedAt);
    if (options.onProgress && durationMs > thresholdMs && !reportedSlowProgress) {
      const seconds = (durationMs / 1000).toFixed(1);
      options.onProgress(`Completed store migration rehearsal in ${seconds}s.`);
    }
    return { durationMs, checkedStores };
  } finally {
    await rm(copyDir, { recursive: true, force: true });
  }
}
