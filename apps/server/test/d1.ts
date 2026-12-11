import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url).href);

/** Committed migration files in `wrangler d1 migrations apply` order (ascending filename). */
export function migrationFiles(): string[] {
  return readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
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
    const statements = readFileSync(join(migrationsDir, file), "utf8")
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter(Boolean);
    await d1.batch(statements.map((statement) => d1.prepare(statement)));
  }
}
