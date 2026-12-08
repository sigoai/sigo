import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url).href);

/**
 * Apply committed migrations to the test database in `wrangler d1 migrations apply` order (ascending filename).
 * Test databases are created fresh each run, so no d1_migrations table is recorded.
 */
export async function applyMigrations<Statement>(d1: {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<unknown>;
}) {
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const statements = readFileSync(join(migrationsDir, file), "utf8")
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter(Boolean);
    await d1.batch(statements.map((statement) => d1.prepare(statement)));
  }
}
