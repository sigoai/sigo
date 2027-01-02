import {
  migrationSetsAt,
  openDurableObjectSqliteStore,
  runNamespaceMigrations,
  type NamespaceMigrationSet,
} from "@sigo/sqlite-store";
import { z } from "zod";

import { adaptSyncStorage } from "./sync-store-durable-object.ts";
import type { WorkspaceFile } from "./workspace-files.ts";
import type { WorkspaceGrants } from "./workspace-grants.ts";
import type { pinRoom, pinStore } from "./workspace-store-capture.ts";

type Capture = NonNullable<Awaited<ReturnType<WorkspaceGrants["capture"]>>>;
export type RebuildPoint = Pick<
  Capture,
  "format" | "workspaceId" | "recoveryGeneration" | "pointId" | "taskNumberLimit"
> & {
  environment: string;
  digest: string;
  files: WorkspaceFile[];
  tables: ReturnType<typeof pinStore>["tables"];
  rooms: (RebuildRoom | { state: "uninitialized"; roomId: string })[];
};
/** Reads rows from `offset`: as many as the page there still has, and always at least one. */
export type ReadPage = (
  name: string,
  offset: number,
  roomId?: string,
) => Promise<Record<string, SqlStorageValue>[]>;
export type RebuildRoom = NonNullable<ReturnType<typeof pinRoom>> & {
  roomId: string;
  state: "closed" | "open";
};
const identifier = z.string().regex(/^[a-z][a-z0-9_]*$/);
const MIGRATIONS = "schema_migrations";
const appliedMigration = z.object({
  namespace: z.string(),
  version: z.number(),
  name: z.string(),
});

/** Every row of a table, page by page. */
async function* pages(
  read: ReadPage,
  { name, rows }: RebuildPoint["tables"][number],
  roomId?: string,
) {
  for (let offset = 0; offset < rows;) {
    const page = await read(name, offset, roomId);
    if (page.length === 0 || page.length > rows - offset) throw new Error("Missing recovery page");
    offset += page.length;
    yield page;
  }
}

async function readMigrations(tables: RebuildPoint["tables"], read: ReadPage, roomId?: string) {
  const table = tables.find(({ name }) => name === MIGRATIONS);
  if (!table) throw new Error("Incomplete recovery schema");
  const applied = [];
  for await (const page of pages(read, table, roomId))
    for (const row of page) applied.push(appliedMigration.parse(row));
  return applied;
}

/** The point can be older than this build, never newer and never from another line of migrations. */
function earlierSets(
  sets: readonly NamespaceMigrationSet[],
  applied: z.infer<typeof appliedMigration>[],
) {
  try {
    return migrationSetsAt(sets, applied);
  } catch (error) {
    throw new Error("Unreviewed recovery migration", { cause: error });
  }
}

/** Removes every table but the ones of the platform, all or none: half a schema cannot be migrated. */
function dropTables(storage: DurableObjectStorage) {
  const { sql } = storage;
  const names = (filter: string) =>
    sql
      .exec(
        `SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_*' AND name NOT GLOB 'sqlite_*' ${filter}`,
      )
      .toArray()
      .map((row) => identifier.parse(row.name));
  storage.transactionSync(() => {
    sql.exec("PRAGMA defer_foreign_keys=ON");
    // The tables inside a search index go with it.
    for (const name of names("AND sql LIKE 'CREATE VIRTUAL TABLE%'"))
      sql.exec("DROP TABLE " + name);
    takeTriggers(sql);
    const tables = new Map(
      names("").map((name) => [
        name,
        sql
          .exec("PRAGMA foreign_key_list(" + name + ")")
          .toArray()
          .map((row) => row.table)
          .filter((other) => other !== name),
      ]),
    );
    for (const name of tables.keys()) sql.exec("DELETE FROM " + name);
    // SQLite cannot drop a table whose reference points to one that is gone.
    while (tables.size) {
      const referenced = new Set([...tables.values()].flat());
      const name = [...tables.keys()].find((it) => !referenced.has(it));
      if (!name) throw new Error("Circular recovery schema");
      sql.exec("DROP TABLE " + name);
      tables.delete(name);
    }
  });
}

/** Drops the triggers and returns what creates them again. */
function takeTriggers(sql: SqlStorage) {
  return sql
    .exec("SELECT name,sql FROM sqlite_master WHERE type='trigger'")
    .toArray()
    .map((row) => {
      sql.exec("DROP TRIGGER " + identifier.parse(row.name));
      return z.string().parse(row.sql);
    });
}

/**
 * Fills an isolated candidate from a point. The point keeps the schema it was taken with: the candidate
 * is built with the migrations the point had, takes its rows, and then runs the later ones, as a
 * Workspace that was never lost would have. A later migration sees no roster, because the candidate
 * takes that from the current grants.
 *
 * Only tables and columns from our own migrations are used. Never execute SQL or import FTS internals,
 * connection state or keys from a point.
 */
export async function importTables(
  storage: DurableObjectStorage,
  sets: readonly NamespaceMigrationSet[],
  tables: RebuildPoint["tables"],
  read: ReadPage,
  roomId?: string,
  beforeUpgrade?: () => Promise<void>,
) {
  const { sql } = storage;
  const store = openDurableObjectSqliteStore(adaptSyncStorage(storage));
  const earlier = earlierSets(sets, await readMigrations(tables, read, roomId));
  dropTables(storage);
  runNamespaceMigrations(store, earlier, { allowUnregisteredObjects: true });

  const prefix = roomId ? "collab_capture_" : "ws_capture_";
  const names = sql
    .exec(
      `SELECT name FROM sqlite_master WHERE type='table'
 AND name NOT GLOB '_*' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'document_search*'
 AND name NOT GLOB ? ORDER BY name`,
      prefix + "*",
    )
    .toArray()
    .map((row) => identifier.parse(row.name));
  if (
    names.join() !==
    tables
      .map((t) => t.name)
      .sort()
      .join()
  )
    throw new Error("Incomplete recovery schema");
  const staging = prefix + "restore_";
  const content = tables.filter(
    ({ name }) =>
      name !== MIGRATIONS && name !== "ws_roster" && !name.startsWith("wsx_explainer_copy_index"),
  );
  for (const entry of content) {
    const { name } = entry;
    const table = staging + identifier.parse(name);
    sql.exec("CREATE TABLE " + table + " AS SELECT * FROM " + name + " LIMIT 0");
    const columns = sql
      .exec("PRAGMA table_info(" + table + ")")
      .toArray()
      .map((r) => identifier.parse(r.name));
    const insert = "INSERT INTO " + table + " VALUES(" + columns.map(() => "?").join() + ")";
    for await (const page of pages(read, entry, roomId))
      storage.transactionSync(() => {
        for (const row of page) {
          if (Object.keys(row).length !== columns.length)
            throw new Error("Incompatible recovery columns");
          if (name === "collab_meta" && row["key"] === "document_edit_key") continue;
          if (
            name === "ws_meta" &&
            ["deleted_at", "roster_version"].includes(z.string().parse(row["key"]))
          )
            continue;
          sql.exec(
            insert,
            ...columns.map((column) => {
              const value = row[column];
              if (value === undefined) throw new Error("Unknown recovery column");
              return value;
            }),
          );
        }
      });
  }
  storage.transactionSync(() => {
    sql.exec("PRAGMA defer_foreign_keys=ON");
    // The rows already hold what the triggers did when they were written.
    const triggers = takeTriggers(sql);
    // Migrations fill some tables themselves, such as the default statuses.
    for (const { name } of content) sql.exec("DELETE FROM " + name);
    for (const { name } of content) {
      sql.exec("INSERT INTO " + name + " SELECT * FROM " + staging + name);
      sql.exec("DROP TABLE " + staging + name);
    }
    for (const trigger of triggers) sql.exec(trigger);
  });
  await beforeUpgrade?.();
  runNamespaceMigrations(store, sets, { allowUnregisteredObjects: true });
}
