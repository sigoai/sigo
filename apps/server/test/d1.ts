import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Miniflare } from "miniflare";

type D1Migrations = Awaited<ReturnType<Miniflare["getD1Database"]>>;

export const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url).href);

/** Committed migration files in `wrangler d1 migrations apply` order (ascending filename). */
export function migrationFiles(): string[] {
  return readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

function migrationStatements(file: string): string[] {
  return readFileSync(join(migrationsDir, file), "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter(Boolean);
}

/**
 * Apply committed migrations to the test database in `wrangler d1 migrations apply` order (ascending filename).
 * Test databases are created fresh each run, so no d1_migrations table is recorded. `files` limits the run to some
 * migrations, for tests that seed rows between two of them.
 */
export async function applyMigrations<Statement>(
  d1: {
    prepare(query: string): Statement;
    batch(statements: Statement[]): Promise<unknown>;
  },
  files: readonly string[] = migrationFiles(),
) {
  for (const file of files) {
    await d1.batch(migrationStatements(file).map((statement) => d1.prepare(statement)));
  }
}

/** A disposable, empty Service database needs no intermediate commits. Keep one D1
 * round trip for setup, leaving seeded migration tests and restarts on per-file batches. */
export async function initializeEmptyDatabase(d1: D1Migrations) {
  const statements = migrationFiles().flatMap(migrationStatements);
  await d1.batch(statements.map((statement) => d1.prepare(statement)));
}

/**
 * Apply only the migrations that a persisted database does not have yet, and record each one with its statements in one
 * batch, so a Service reopened on the same data (`persistRoot`) starts without replaying its schema.
 */
export async function applyPendingMigrations(d1: D1Migrations) {
  await d1.batch([
    d1.prepare("CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT PRIMARY KEY NOT NULL)"),
  ]);
  const { results } = await d1.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
  const applied = new Set(results.map((row) => row.name));
  for (const file of migrationFiles()) {
    if (applied.has(file)) continue;
    await d1.batch([
      ...migrationStatements(file).map((statement) => d1.prepare(statement)),
      d1.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(file),
    ]);
  }
}
