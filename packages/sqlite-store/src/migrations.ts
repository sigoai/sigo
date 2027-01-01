import { z } from "zod";

import {
  type AppliedMigration,
  type MigrationReport,
  type NamespaceMigrationSet,
  type RunNamespaceMigrationsOptions,
  type SchemaObject,
  type SqliteExecutor,
  SqliteMigrationError,
  SqlitePrefixViolationError,
  type SqliteStore,
} from "./types.ts";

const SCHEMA_MIGRATIONS_TABLE = "schema_migrations";
const NAMESPACE_PATTERN = /^[a-z][a-z0-9_-]*$/;
const PREFIX_PATTERN = /^[a-z][a-z0-9_]*_$/;
const PRIMARY_TABLE_PATTERN = /^[a-z][a-z0-9_]*$/;

const schemaObjectRowSchema = z.object({
  type: z.enum(["table", "index", "trigger"]),
  name: z.string(),
});

const appliedMigrationRowSchema = z.object({
  namespace: z.string(),
  version: z.number().int().positive(),
  name: z.string(),
  applied_at: z.number().int(),
});

function ensureMigrationsTable(tx: SqliteExecutor): void {
  tx.exec(`
    CREATE TABLE IF NOT EXISTS ${SCHEMA_MIGRATIONS_TABLE} (
      namespace TEXT NOT NULL,
      version INTEGER NOT NULL,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL,
      PRIMARY KEY (namespace, version)
    )
  `);
}

function isInternalObject(name: string): boolean {
  return name === SCHEMA_MIGRATIONS_TABLE || name.startsWith("sqlite_") || name.startsWith("_cf_");
}

/** List all user-defined tables, indexes, and triggers currently present in SQLite. */
export function listSchemaObjects(executor: SqliteExecutor): SchemaObject[] {
  const rows = executor.all(
    "SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger') ORDER BY type, name",
  );
  const objects: SchemaObject[] = [];
  for (const raw of rows) {
    const parsed = schemaObjectRowSchema.safeParse(raw);
    if (!parsed.success) continue;
    if (isInternalObject(parsed.data.name)) continue;
    objects.push(parsed.data);
  }
  return objects;
}

/** List applied migrations recorded in `schema_migrations`, optionally filtered by namespace. */
export function listAppliedMigrations(
  executor: SqliteExecutor,
  namespace?: string,
): Array<AppliedMigration & { readonly appliedAt: number }> {
  const tableExists = executor.get(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    SCHEMA_MIGRATIONS_TABLE,
  );
  if (!tableExists) return [];

  const rows =
    namespace === undefined
      ? executor.all(
          `SELECT namespace, version, name, applied_at FROM ${SCHEMA_MIGRATIONS_TABLE} ORDER BY namespace, version`,
        )
      : executor.all(
          `SELECT namespace, version, name, applied_at FROM ${SCHEMA_MIGRATIONS_TABLE} WHERE namespace = ? ORDER BY version`,
          namespace,
        );

  const result: Array<AppliedMigration & { readonly appliedAt: number }> = [];
  for (const raw of rows) {
    const parsed = appliedMigrationRowSchema.safeParse(raw);
    if (!parsed.success) {
      throw new SqliteMigrationError("Corrupt row in schema_migrations table.");
    }
    result.push({
      namespace: parsed.data.namespace,
      version: parsed.data.version,
      name: parsed.data.name,
      appliedAt: parsed.data.applied_at,
    });
  }
  return result;
}

function validateMigrationSets(sets: readonly NamespaceMigrationSet[]): void {
  const seenNamespaces = new Set<string>();
  const validated: NamespaceMigrationSet[] = [];

  for (const set of sets) {
    if (!NAMESPACE_PATTERN.test(set.namespace)) {
      throw new SqliteMigrationError(`Invalid migration namespace: "${set.namespace}"`);
    }
    if (seenNamespaces.has(set.namespace)) {
      throw new SqliteMigrationError(`Duplicate migration namespace: "${set.namespace}"`);
    }
    seenNamespaces.add(set.namespace);

    if (!PREFIX_PATTERN.test(set.prefix) || set.prefix.startsWith("sqlite_")) {
      throw new SqliteMigrationError(
        `Invalid SQLite prefix "${set.prefix}" for namespace "${set.namespace}" (must match /^[a-z][a-z0-9_]*_$/ and not start with sqlite_).`,
      );
    }

    const { primaryTable } = set;
    if (
      primaryTable !== undefined &&
      (!PRIMARY_TABLE_PATTERN.test(primaryTable) || isInternalObject(primaryTable))
    ) {
      throw new SqliteMigrationError(
        `Invalid SQLite primary table "${primaryTable}" for namespace "${set.namespace}".`,
      );
    }

    for (const existing of validated) {
      if (set.prefix.startsWith(existing.prefix) || existing.prefix.startsWith(set.prefix)) {
        throw new SqliteMigrationError(
          `Overlapping SQLite prefixes: "${existing.prefix}" (${existing.namespace}) and "${set.prefix}" (${set.namespace}).`,
        );
      }
      if (
        (primaryTable !== undefined &&
          (primaryTable === existing.primaryTable || primaryTable.startsWith(existing.prefix))) ||
        existing.primaryTable?.startsWith(set.prefix)
      ) {
        throw new SqliteMigrationError(
          `Overlapping SQLite primary table ownership for namespaces "${existing.namespace}" and "${set.namespace}".`,
        );
      }
    }
    validated.push(set);

    let previousVersion = 0;
    for (const migration of set.migrations) {
      if (!Number.isInteger(migration.version) || migration.version <= 0) {
        throw new SqliteMigrationError(
          `Migration version must be a positive integer in namespace "${set.namespace}": ${migration.version}`,
        );
      }
      if (migration.version <= previousVersion) {
        throw new SqliteMigrationError(
          `Migrations in namespace "${set.namespace}" must be strictly increasing (got ${migration.version} after ${previousVersion}).`,
        );
      }
      previousVersion = migration.version;
    }
  }
}

/** Verify every user-defined SQLite object has an allowed prefix or exact primary table name. */
export function assertNamespacePrefixes(
  executor: SqliteExecutor,
  allowedPrefixes: readonly string[],
  allowedPrimaryTables: readonly string[] = [],
): void {
  const violations = listSchemaObjects(executor).filter(
    (obj) =>
      !allowedPrefixes.some((prefix) => obj.name.startsWith(prefix)) &&
      !(obj.type === "table" && allowedPrimaryTables.includes(obj.name)),
  );
  if (violations.length > 0) {
    const primaryTables =
      allowedPrimaryTables.length === 0
        ? ""
        : ` or primary tables (${allowedPrimaryTables.join(", ")})`;
    throw new SqlitePrefixViolationError(
      "*",
      allowedPrefixes.join(" | "),
      violations,
      `Found SQLite schema objects outside registered namespace prefixes (${allowedPrefixes.join(", ")})${primaryTables}: ${violations.map((v) => `${v.type}:${v.name}`).join(", ")}`,
    );
  }
}

/**
 * Run independent per-namespace migrations with strict table/index/trigger prefix enforcement.
 * Each pending migration executes inside a transaction and rolls back immediately if any newly
 * created SQLite object falls outside its namespace's prefix or its exact primary table name.
 */
const DEFAULT_MIGRATION_PROGRESS_THRESHOLD_MS = 2_000;

export function runNamespaceMigrations(
  store: SqliteStore,
  sets: readonly NamespaceMigrationSet[],
  options: RunNamespaceMigrationsOptions = {},
): MigrationReport {
  validateMigrationSets(sets);
  const now = options.now ?? (() => Date.now());
  const progressThresholdMs =
    options.progressThresholdMs ?? DEFAULT_MIGRATION_PROGRESS_THRESHOLD_MS;
  const startedAt = now();
  const applied: AppliedMigration[] = [];

  store.transaction((tx) => {
    ensureMigrationsTable(tx);
  });

  const pendingBySet = sets.map((set) => {
    const existingVersions = new Set(
      listAppliedMigrations(store, set.namespace).map((row) => row.version),
    );
    return {
      set,
      pending: set.migrations.filter((migration) => !existingVersions.has(migration.version)),
    };
  });
  const totalPending = pendingBySet.reduce((sum, entry) => sum + entry.pending.length, 0);

  for (const { set, pending } of pendingBySet) {
    for (const migration of pending) {
      store.transaction((tx) => {
        const beforeKeys = new Set(listSchemaObjects(tx).map((obj) => `${obj.type}:${obj.name}`));

        tx.exec(typeof migration.sql === "string" ? migration.sql : migration.sql(tx));

        const created = listSchemaObjects(tx).filter(
          (obj) => !beforeKeys.has(`${obj.type}:${obj.name}`),
        );
        const violations = created.filter(
          (obj) =>
            !obj.name.startsWith(set.prefix) &&
            !(obj.type === "table" && obj.name === set.primaryTable),
        );
        if (violations.length > 0) {
          throw new SqlitePrefixViolationError(set.namespace, set.prefix, violations);
        }

        tx.run(
          `INSERT INTO ${SCHEMA_MIGRATIONS_TABLE} (namespace, version, name, applied_at) VALUES (?, ?, ?, ?)`,
          set.namespace,
          migration.version,
          migration.name,
          now(),
        );
      });

      applied.push({
        namespace: set.namespace,
        version: migration.version,
        name: migration.name,
      });

      const elapsedMs = Math.max(0, now() - startedAt);
      if (options.onProgress && elapsedMs > progressThresholdMs) {
        options.onProgress({
          namespace: set.namespace,
          version: migration.version,
          name: migration.name,
          elapsedMs,
          completed: applied.length,
          total: totalPending,
        });
      }
    }
  }

  if (!options.allowUnregisteredObjects) {
    assertNamespacePrefixes(
      store,
      sets.map((set) => set.prefix),
      sets.flatMap((set) => (set.primaryTable === undefined ? [] : [set.primaryTable])),
    );
  }

  const durationMs = Math.max(0, now() - startedAt);
  return { applied, durationMs };
}

function migrationKey({ namespace, version, name }: AppliedMigration): string {
  return `${namespace}/${version}/${name}`;
}

/**
 * The migration sets as they were when only `applied` had run, so that an older database can be built
 * again and then brought forward. Throws when `applied` holds a migration that the sets do not have, or
 * leaves out one that comes before another it holds.
 */
export function migrationSetsAt(
  sets: readonly NamespaceMigrationSet[],
  applied: readonly AppliedMigration[],
): NamespaceMigrationSet[] {
  const earlier = sets.map((set) => {
    const versions = applied.filter((row) => row.namespace === set.namespace).length;
    return { ...set, migrations: set.migrations.slice(0, versions) };
  });
  const known = new Set(
    earlier.flatMap(({ namespace, migrations }) =>
      migrations.map(({ version, name }) => migrationKey({ namespace, version, name })),
    ),
  );
  const given = new Set(applied.map(migrationKey));
  if (
    given.size !== applied.length ||
    given.size !== known.size ||
    [...given].some((it) => !known.has(it))
  )
    throw new SqliteMigrationError(
      "The applied migrations are not an earlier state of these sets.",
    );
  return earlier;
}
