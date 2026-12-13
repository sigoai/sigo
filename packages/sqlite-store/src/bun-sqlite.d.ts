// Keep the driver's typed surface local so Bun's runtime globals cannot augment Node and browser consumers.
declare module "bun:sqlite" {
  type BindValue = import("./types.ts").SqliteValue;

  export class Database {
    constructor(path: string, options: { strict: boolean; safeIntegers: boolean });
    exec(sql: string): void;
    query<Row = unknown>(
      sql: string,
    ): {
      run(...params: readonly BindValue[]): { changes: number; lastInsertRowid: number | bigint };
      get(...params: readonly BindValue[]): Row | null;
      all(...params: readonly BindValue[]): Row[];
    };
    close(): void;
  }
}
