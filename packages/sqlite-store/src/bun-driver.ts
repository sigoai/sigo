import { Database } from "bun:sqlite";

import { type FileSqliteStoreOptions, openFileSqliteStore } from "./file-driver.ts";
import type { SqliteRow, SqliteRunResult, SqliteStore, SqliteValue } from "./types.ts";

function toSafeNumber(integer: bigint | number): number {
  const value = Number(integer);
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(
      `SQLite integer is too large to represent as a JavaScript number: ${integer}`,
    );
  }
  return value;
}

function normalizeRow(row: SqliteRow): SqliteRow {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === "bigint" ? toSafeNumber(value) : value,
    ]),
  );
}

/** Open a Bun SQLite store with the same connection and transaction policy as the Node store. */
export function openBunSqliteStore(
  path: string,
  options: FileSqliteStoreOptions = {},
): SqliteStore {
  return openFileSqliteStore("bun", path, options, () => {
    const db = new Database(path, { strict: true, safeIntegers: true });
    return {
      exec(sql: string): void {
        db.exec(sql);
      },
      run(sql: string, ...params: readonly SqliteValue[]): SqliteRunResult {
        const { changes, lastInsertRowid } = db.query(sql).run(...params);
        return { changes, lastInsertRowid: toSafeNumber(lastInsertRowid) };
      },
      get(sql: string, ...params: readonly SqliteValue[]): SqliteRow | undefined {
        const row = db.query<SqliteRow, SqliteValue[]>(sql).get(...params);
        return row ? normalizeRow(row) : undefined;
      },
      all(sql: string, ...params: readonly SqliteValue[]): SqliteRow[] {
        return db
          .query<SqliteRow, SqliteValue[]>(sql)
          .all(...params)
          .map(normalizeRow);
      },
      close(): void {
        db.close();
      },
    };
  });
}
