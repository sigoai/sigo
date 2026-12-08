import type {
  DurableObjectSqliteStorage,
  DurableObjectSqlValue,
  SqliteExecutor,
  SqliteRow,
  SqliteRunResult,
  SqliteStore,
  SqliteValue,
} from "./types.ts";

function toDurableObjectBinding(value: SqliteValue): DurableObjectSqlValue {
  if (typeof value === "bigint") {
    const numeric = Number(value);
    if (!Number.isSafeInteger(numeric)) {
      throw new RangeError(
        `Durable Object SQLite cannot bind bigint outside safe integer range: ${value}`,
      );
    }
    return numeric;
  }
  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    return copy.buffer;
  }
  return value;
}

function toSqliteRow(raw: Record<string, DurableObjectSqlValue>): SqliteRow {
  const row: SqliteRow = {};
  for (const [key, value] of Object.entries(raw)) {
    row[key] = value instanceof ArrayBuffer ? new Uint8Array(value) : value;
  }
  return row;
}

/**
 * Split multi-statement SQL DDL scripts into individual executable statements while
 * preserving `CREATE TRIGGER ... BEGIN ... END;` blocks, comments, and quoted literals.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let beginEndDepth = 0;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i] ?? "";
    const next = sql[i + 1] ?? "";

    if (inLineComment) {
      current += ch;
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      current += ch;
      if (ch === "*" && next === "/") {
        current += next;
        i += 1;
        inBlockComment = false;
      }
      continue;
    }
    if (inSingle) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      current += ch;
      if (ch === '"' && next === '"') {
        current += next;
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      current += "--";
      i += 1;
      inLineComment = true;
      continue;
    }
    if (ch === "/" && next === "*") {
      current += "/*";
      i += 1;
      inBlockComment = true;
      continue;
    }
    if (ch === "'") {
      current += ch;
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      current += ch;
      inDouble = true;
      continue;
    }

    // Track BEGIN ... END inside CREATE TRIGGER bodies.
    if (/[A-Za-z]/.test(ch)) {
      const prev = i > 0 ? (sql[i - 1] ?? "") : "";
      if (!/[A-Za-z0-9_]/.test(prev)) {
        const rest = sql.slice(i);
        const beginMatch = /^BEGIN\b/i.exec(rest);
        if (beginMatch && /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(current)) {
          beginEndDepth += 1;
        } else if (beginEndDepth > 0 && /^END\b/i.exec(rest)) {
          beginEndDepth -= 1;
        }
      }
    }

    if (ch === ";" && beginEndDepth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) statements.push(trimmed);
      current = "";
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

function createDurableObjectExecutor(storage: DurableObjectSqliteStorage): SqliteExecutor {
  return {
    exec(sql: string): void {
      for (const statement of splitSqlStatements(sql)) {
        storage.sql.exec(statement);
      }
    },
    run(sql: string, ...params: readonly SqliteValue[]): SqliteRunResult {
      const cursor = storage.sql.exec(sql, ...params.map(toDurableObjectBinding));
      return { changes: cursor.rowsWritten ?? 0 };
    },
    get(sql: string, ...params: readonly SqliteValue[]): SqliteRow | undefined {
      const cursor = storage.sql.exec(sql, ...params.map(toDurableObjectBinding));
      const first = cursor.next();
      if (first.done) return undefined;
      return toSqliteRow(first.value);
    },
    all(sql: string, ...params: readonly SqliteValue[]): SqliteRow[] {
      const cursor = storage.sql.exec(sql, ...params.map(toDurableObjectBinding));
      return cursor.toArray().map(toSqliteRow);
    },
  };
}

/**
 * Wrap a Cloudflare Durable Object's SQLite storage (`ctx.storage`) as a unified `SqliteStore`.
 * Uses `storage.transactionSync` when available so multi-repository mutations stay atomic.
 */
export function openDurableObjectSqliteStore(storage: DurableObjectSqliteStorage): SqliteStore {
  const executor = createDurableObjectExecutor(storage);
  let inTx = false;

  return {
    driver: "durable-object",
    exec(sql: string): void {
      executor.exec(sql);
    },
    run(sql: string, ...params: readonly SqliteValue[]): SqliteRunResult {
      return executor.run(sql, ...params);
    },
    get(sql: string, ...params: readonly SqliteValue[]): SqliteRow | undefined {
      return executor.get(sql, ...params);
    },
    all(sql: string, ...params: readonly SqliteValue[]): SqliteRow[] {
      return executor.all(sql, ...params);
    },
    transaction<T>(fn: (tx: SqliteExecutor) => T): T {
      if (inTx || !storage.transactionSync) {
        return fn(executor);
      }
      inTx = true;
      try {
        return storage.transactionSync(() => fn(executor));
      } finally {
        inTx = false;
      }
    },
    close(): void {
      // Durable Object owns its SQLite storage lifecycle; nothing to close here.
    },
  };
}
