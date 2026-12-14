import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { migrateStateDirectoryStores } from "@sigo/host-daemon/store-migrations";
import { openSqliteReader, type openNodeSqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import { INTERNAL_MIGRATE_ARGUMENT } from "./internal-arguments.ts";

export { INTERNAL_MIGRATE_ARGUMENT };

/** Line prefix emitted on stderr by the candidate rehearsal subprocess when migrations exceed 2000 ms. */
export const MIGRATION_PROGRESS_PREFIX = "SIGO_MIGRATION_PROGRESS:";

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
const CANDIDATE_MIGRATION_TIMEOUT_MS = 120_000;

const quickCheckRowSchema = z.object({
  quick_check: z.string(),
});

export interface MigrationRehearsalOptions {
  readonly stateDirectory: string;
  readonly now?: () => number;
  readonly progressThresholdMs?: number;
  readonly onProgress?: (message: string) => void;
  /** Candidate migration step executed against the isolated state copy. */
  readonly runCandidateMigration?: (
    copyDirectory: string,
    reportProgress: (message: string) => void,
  ) => Promise<void>;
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
 * Execute candidate SQLite store migrations inside `copyDir` and stream >2s progress lines to stderr
 * so the parent updater can forward them to the user.
 */
export function runInternalMigrationRehearsal(
  args: readonly string[],
  openStore?: typeof openNodeSqliteStore,
): void {
  const copyDir = args[0];
  if (!copyDir || args.length !== 1) {
    throw new Error("Migration rehearsal requires a single copy directory path.");
  }
  migrateStateDirectoryStores({
    stateDirectory: copyDir,
    ...(openStore && { openStore }),
    progressThresholdMs: DEFAULT_PROGRESS_THRESHOLD_MS,
    onProgress(progress) {
      const seconds = (progress.elapsedMs / 1000).toFixed(1);
      process.stderr.write(
        `${MIGRATION_PROGRESS_PREFIX}Migrating ${progress.namespace} (${progress.completed}/${progress.total}, ${seconds}s)...\n`,
      );
    },
  });
}

/**
 * Create a candidate migration runner that invokes `candidateExecutable` with
 * `--internal-rehearse-migrations <copyDir>` and streams any `SIGO_MIGRATION_PROGRESS:` updates.
 */
export function createCandidateMigrationRunner(
  candidateExecutable: string,
  extraArgs: readonly string[] = [],
): (copyDirectory: string, reportProgress: (message: string) => void) => Promise<void> {
  return (copyDirectory, reportProgress) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(
        candidateExecutable,
        [...extraArgs, INTERNAL_MIGRATE_ARGUMENT, copyDirectory],
        {
          stdio: ["ignore", "pipe", "pipe"],
          env: process.env,
        },
      );
      let stderrBuffer = "";
      const errorLines: string[] = [];
      let settled = false;
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        if (!settled) {
          settled = true;
          reject(new Error("Candidate store migration rehearsal timed out."));
        }
      }, CANDIDATE_MIGRATION_TIMEOUT_MS);
      timer.unref();

      const processLine = (line: string) => {
        if (line.startsWith(MIGRATION_PROGRESS_PREFIX)) {
          const message = line.slice(MIGRATION_PROGRESS_PREFIX.length).trim();
          if (message) reportProgress(message);
          return;
        }
        if (line.trim()) errorLines.push(line.trim());
      };

      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderrBuffer += chunk;
        for (;;) {
          const newline = stderrBuffer.indexOf("\n");
          if (newline === -1) break;
          processLine(stderrBuffer.slice(0, newline));
          stderrBuffer = stderrBuffer.slice(newline + 1);
        }
      });

      child.once("error", (error) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        reject(new Error(`Candidate migration rehearsal could not start: ${error.message}`));
      });

      child.once("close", (code, signal) => {
        clearTimeout(timer);
        if (stderrBuffer) processLine(stderrBuffer);
        if (settled) return;
        settled = true;
        if (code === 0) {
          resolve();
          return;
        }
        const detail = errorLines.slice(-3).join(" ");
        reject(
          new Error(
            detail
              ? `Candidate store migration rehearsal failed: ${detail}`
              : `Candidate store migration rehearsal failed (${code ?? signal ?? "unknown"}).`,
          ),
        );
      });
    });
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
    await chmod(copyDir, 0o700);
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
    const reportProgress = (message: string) => {
      reportedSlowProgress = true;
      options.onProgress?.(message);
    };
    const progressTimer =
      options.onProgress &&
      setTimeout(() => {
        if (!reportedSlowProgress) {
          reportProgress("Migrating local Sigo stores before upgrade...");
        }
      }, thresholdMs);
    progressTimer?.unref();

    try {
      for (const store of presentStores) {
        verifySqliteStoreCopy(join(copyDir, store), store);
        checkedStores.push(store);
      }
      if (options.runCandidateMigration) {
        await options.runCandidateMigration(copyDir, reportProgress);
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
