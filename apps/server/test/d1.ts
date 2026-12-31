import { createHash } from "node:crypto";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Miniflare } from "miniflare";

type D1Migrations = Awaited<ReturnType<Miniflare["getD1Database"]>>;

/** D1 names its files after the database id, so a copied database opens only under the same id. */
export const DATABASE_ID = "sigo";

const cacheDir = fileURLToPath(
  new URL("../node_modules/.cache/sigo-test-d1", import.meta.url).href,
);
// The resolved path holds the version: another Miniflare can store D1 in another layout.
const miniflareVersion = createRequire(import.meta.url).resolve("miniflare");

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

/**
 * A `d1Persist` directory with every committed migration applied. Replaying the schema was more than half of a Service
 * start, so it runs once for each set of migrations, and each Service gets its own copy.
 */
async function migratedDatabase(): Promise<string> {
  const hash = createHash("sha256").update(miniflareVersion);
  for (const file of migrationFiles()) {
    hash.update(`\0${file}\0`).update(readFileSync(join(migrationsDir, file)));
  }
  const ready = join(cacheDir, hash.digest("hex"));
  if (existsSync(ready)) return ready;
  mkdirSync(cacheDir, { recursive: true });
  const building = mkdtempSync(join(cacheDir, "building-"));
  try {
    const miniflare = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(null); } };",
      d1Databases: { DB: DATABASE_ID },
      d1Persist: building,
    });
    try {
      await applyPendingMigrations(await miniflare.getD1Database("DB"));
    } finally {
      await miniflare.dispose();
    }
    try {
      renameSync(building, ready);
    } catch (error) {
      // Another test process finished the same database first.
      if (!existsSync(ready)) throw error;
    }
  } finally {
    rmSync(building, { recursive: true, force: true });
  }
  return ready;
}

/** Puts a migrated, empty database in `directory`, which must not exist yet. */
export async function copyMigratedDatabase(directory: string): Promise<void> {
  cpSync(await migratedDatabase(), directory, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
  });
}
