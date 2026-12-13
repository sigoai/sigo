/** Primitive values accepted as SQLite bind parameters. */
export type SqliteValue = string | number | bigint | Uint8Array | null;

/** Row returned from SQLite queries; narrow with Zod at boundaries. */
export type SqliteRow = Record<string, unknown>;

/** Result metadata from a mutating SQL statement. */
export interface SqliteRunResult {
  readonly changes: number;
  readonly lastInsertRowid?: number | bigint;
}

/** Synchronous SQLite statement execution handle (safe inside single-transaction units of work). */
export interface SqliteExecutor {
  exec(sql: string): void;
  run(sql: string, ...params: readonly SqliteValue[]): SqliteRunResult;
  get(sql: string, ...params: readonly SqliteValue[]): SqliteRow | undefined;
  all(sql: string, ...params: readonly SqliteValue[]): SqliteRow[];
}

/** Unified SQLite store supporting Node, Bun, and Cloudflare Durable Object SQLite. */
export interface SqliteStore extends SqliteExecutor {
  readonly driver: "node" | "bun" | "durable-object";
  /** Run multiple repository operations atomically in a single SQLite transaction. */
  transaction<T>(fn: (tx: SqliteExecutor) => T): T;
  close(): void;
}

/** Values accepted by Cloudflare Durable Object SQLite bindings. */
export type DurableObjectSqlValue = ArrayBuffer | string | number | null;

/** Structural cursor returned by Cloudflare Durable Object `ctx.storage.sql.exec`. */
export interface DurableObjectSqlCursor {
  readonly rowsWritten?: number;
  next():
    | { readonly done?: false; readonly value: Record<string, DurableObjectSqlValue> }
    | { readonly done: true; readonly value?: undefined };
  toArray(): Record<string, DurableObjectSqlValue>[];
}

/**
 * Structural subset of Cloudflare Durable Object SQLite storage (`ctx.storage`).
 * Typed structurally so `@sigo/sqlite-store` requires no Workers runtime type dependency.
 */
export interface DurableObjectSqliteStorage {
  readonly sql: {
    exec(query: string, ...bindings: DurableObjectSqlValue[]): DurableObjectSqlCursor;
  };
  transactionSync?<T>(closure: () => T): T;
}

/** Single forward-only schema migration owned by one namespace. */
export interface SqliteMigration {
  readonly version: number;
  readonly name: string;
  /** Resolve schema-dependent SQL inside the migration transaction. */
  readonly sql: string | ((tx: SqliteExecutor) => string);
}

/** Independent schema migration stream owned by one bounded context or foundation package. */
export interface NamespaceMigrationSet {
  readonly namespace: string;
  readonly prefix: string;
  /** Exact primary table name allowed alongside objects with the namespace prefix. */
  readonly primaryTable?: string;
  readonly migrations: readonly SqliteMigration[];
}

/** Metadata for one migration applied during startup. */
export interface AppliedMigration {
  readonly namespace: string;
  readonly version: number;
  readonly name: string;
}

/** Summary returned by `runNamespaceMigrations`. */
export interface MigrationReport {
  readonly applied: readonly AppliedMigration[];
}

/** Schema object entry discovered in `sqlite_master`. */
export interface SchemaObject {
  readonly type: "table" | "index" | "trigger";
  readonly name: string;
}

/** Options controlling migration execution and startup prefix verification. */
export interface RunNamespaceMigrationsOptions {
  /** Clock used for `schema_migrations.applied_at` (defaults to `Date.now`). */
  readonly now?: () => number;
  /** Skip checking pre-existing objects outside registered namespaces (default false). */
  readonly allowUnregisteredObjects?: boolean;
}

/** Base error for invalid migration definitions, version gaps, or duplicate namespaces. */
export class SqliteMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SqliteMigrationError";
  }
}

/** Raised when a migration creates or leaves a table, index, or trigger outside its declared prefix. */
export class SqlitePrefixViolationError extends SqliteMigrationError {
  readonly namespace: string;
  readonly expectedPrefix: string;
  readonly violations: readonly SchemaObject[];

  constructor(
    namespace: string,
    expectedPrefix: string,
    violations: readonly SchemaObject[],
    message?: string,
  ) {
    const detail = violations.map((obj) => `${obj.type}:${obj.name}`).join(", ");
    super(
      message ??
        `SQLite prefix violation for namespace "${namespace}" (expected prefix "${expectedPrefix}"): ${detail}`,
    );
    this.name = "SqlitePrefixViolationError";
    this.namespace = namespace;
    this.expectedPrefix = expectedPrefix;
    this.violations = violations;
  }
}
