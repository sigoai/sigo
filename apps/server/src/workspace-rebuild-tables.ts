import { z } from "zod";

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

// Only use tables and columns from the candidate's own forward migrations. Never
// execute SQL or import FTS internals, connection state or keys from a point.
export async function importTables(
  storage: DurableObjectStorage,
  tables: RebuildPoint["tables"],
  read: ReadPage,
  roomId?: string,
) {
  const { sql } = storage;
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
    ({ name }) => name !== "ws_roster" && !name.startsWith("wsx_explainer_copy_index"),
  );
  for (const { name, rows } of content) {
    identifier.parse(name);
    const table = staging + name;
    sql.exec("DROP TABLE IF EXISTS " + table);
    sql.exec("CREATE TABLE " + table + " AS SELECT * FROM " + name + " LIMIT 0");
    if (!rows) continue;
    const columns = sql
      .exec("PRAGMA table_info(" + table + ")")
      .toArray()
      .map((r) => identifier.parse(r.name));
    const insert = "INSERT INTO " + table + " VALUES(" + columns.map(() => "?").join() + ")";
    for (let offset = 0; offset < rows;) {
      const page = await read(name, offset, roomId);
      if (page.length === 0 || page.length > rows - offset)
        throw new Error("Missing recovery page");
      offset += page.length;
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
  }
  storage.transactionSync(() => {
    const local = "SELECT namespace,version,name FROM schema_migrations";
    const source = "SELECT namespace,version,name FROM " + staging + "schema_migrations";
    // The candidate always builds ws_roster from current grants. A point taken
    // before the pause column can use that migration without importing old rows.
    if (!roomId && sql.exec(local + " EXCEPT " + source).toArray().length === 1) {
      sql.exec(
        "INSERT INTO " +
          staging +
          "schema_migrations SELECT * FROM schema_migrations WHERE namespace='workspace-store' AND version=17 AND name='pause_workspace_members' AND NOT EXISTS (SELECT 1 FROM " +
          staging +
          "schema_migrations WHERE namespace='workspace-store' AND version>=17)",
      );
    }
    if (
      sql.exec(local + " EXCEPT " + source).toArray().length ||
      sql.exec(source + " EXCEPT " + local).toArray().length ||
      sql.exec("SELECT COUNT(*) n FROM schema_migrations").one().n !==
        sql.exec("SELECT COUNT(*) n FROM " + staging + "schema_migrations").one().n
    )
      throw new Error("Unreviewed recovery migration");
    sql.exec("PRAGMA defer_foreign_keys=ON");
    for (const { name } of content)
      if (name !== "schema_migrations") sql.exec("DELETE FROM " + name);
    for (const { name } of content) {
      if (name !== "schema_migrations")
        sql.exec("INSERT INTO " + name + " SELECT * FROM " + staging + name);
      sql.exec("DROP TABLE " + staging + name);
    }
  });
}
