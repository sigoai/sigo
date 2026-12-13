import { lstatSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { openFileSqliteStore, type FileSqliteStoreOptions } from "./file-driver.ts";
import type {
  SqliteExecutor,
  SqliteRow,
  SqliteRunResult,
  SqliteStore,
  SqliteValue,
} from "./types.ts";

export { assertPrivateStateDirectory } from "./file-driver.ts";

/**
 * Open an existing SQLite file for reads only, in Node and in the compiled Bun runtime.
 *
 * Bun's read-only mode cannot open a closed WAL database whose `-wal` and `-shm` files were removed,
 * which is the normal state after its writer shuts down. A read-write connection restricted with
 * `query_only` can recreate those files and still rejects every write. The file is never created.
 */
export function openSqliteReader(
  path: string,
  { timeoutMs = 0 }: { readonly timeoutMs?: number } = {},
): DatabaseSync {
  if (!lstatSync(path).isFile()) throw new Error("SQLite database must be a regular file.");
  const database = new DatabaseSync(path, { timeout: timeoutMs });
  try {
    database.exec("PRAGMA query_only = ON");
  } catch (error) {
    database.close();
    throw error;
  }
  return database;
}

/** Options for opening a Node SQLite store. */
export type NodeSqliteStoreOptions = FileSqliteStoreOptions;

function toNodeInput(value: SqliteValue): SQLInputValue {
  return value;
}

function toSqliteRow(raw: unknown): SqliteRow | undefined {
  if (raw === undefined || raw === null || typeof raw !== "object") return undefined;
  const row: SqliteRow = {};
  for (const [key, value] of Object.entries(raw)) {
    row[key] = value;
  }
  return row;
}

function createNodeExecutor(db: DatabaseSync): SqliteExecutor {
  return {
    exec(sql: string): void {
      db.exec(sql);
    },
    run(sql: string, ...params: readonly SqliteValue[]): SqliteRunResult {
      const result = db.prepare(sql).run(...params.map(toNodeInput));
      return {
        changes: Number(result.changes),
        ...(result.lastInsertRowid !== undefined && { lastInsertRowid: result.lastInsertRowid }),
      };
    },
    get(sql: string, ...params: readonly SqliteValue[]): SqliteRow | undefined {
      return toSqliteRow(db.prepare(sql).get(...params.map(toNodeInput)));
    },
    all(sql: string, ...params: readonly SqliteValue[]): SqliteRow[] {
      const rawRows = db.prepare(sql).all(...params.map(toNodeInput));
      const rows: SqliteRow[] = [];
      for (const raw of rawRows) {
        const row = toSqliteRow(raw);
        if (row) rows.push(row);
      }
      return rows;
    },
  };
}

/** Open a Node SQLite store backed by `node:sqlite`. */
export function openNodeSqliteStore(
  path: string,
  options: NodeSqliteStoreOptions = {},
): SqliteStore {
  return openFileSqliteStore("node", path, options, () => {
    const db = new DatabaseSync(path);
    return { ...createNodeExecutor(db), close: () => db.close() };
  });
}
