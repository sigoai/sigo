import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import type {
  SqliteExecutor,
  SqliteRow,
  SqliteRunResult,
  SqliteStore,
  SqliteValue,
} from "./types.ts";

/** Options for opening a Node SQLite database via `node:sqlite`. */
export interface NodeSqliteStoreOptions {
  /** Create a private parent directory and verify its permissions (default false). */
  readonly privateDir?: boolean;
  /** Busy timeout in milliseconds (default 5000). */
  readonly busyTimeoutMs?: number;
  /** Enable WAL journal mode for file-backed databases (default true). */
  readonly wal?: boolean;
}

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

export function assertPrivateStateDirectory(directory: string): void {
  if (process.platform !== "win32") {
    if ((statSync(directory).mode & 0o077) !== 0) {
      throw new Error("The Sigo state directory must be private (mode 0700).");
    }
    return;
  }

  const resolved = realpathSync(directory);
  const path = relative(realpathSync(homedir()), resolved);
  if (!path || isAbsolute(path) || path === ".." || path.startsWith(".." + sep)) {
    throw new Error("The Sigo state directory must be inside your Windows user profile.");
  }

  // Windows does not implement Unix mode bits. Check the directory's ACL before opening credentials.
  const system = process.env.SystemRoot;
  if (!system || !isAbsolute(system)) throw new Error("Windows system directory is unavailable.");
  execFileSync(
    join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      [
        "$ErrorActionPreference = 'Stop'",
        "$sid = [System.Security.Principal.SecurityIdentifier]",
        "$sections = [System.Security.AccessControl.AccessControlSections]'Access, Owner'",
        "$acl = [System.IO.Directory]::GetAccessControl($env:SIGO_PRIVATE_DIRECTORY, $sections)",
        "$current = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
        "$trusted = @($current, 'S-1-5-18', 'S-1-5-32-544')",
        "if ($acl.GetOwner($sid).Value -notin $trusted) { throw 'Unexpected Sigo directory owner' }",
        "foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {",
        "  if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in $trusted) { continue }",
        "  if ($rule.IdentityReference.Value -eq 'S-1-3-0' -and ($rule.PropagationFlags -band 2)) { continue }",
        "  throw 'The Sigo state directory is shared with another Windows principal'",
        "}",
      ].join("\n"),
    ],
    {
      env: { ...process.env, SIGO_PRIVATE_DIRECTORY: resolved },
      timeout: 10_000,
      windowsHide: true,
    },
  );
}

/**
 * Open a Node SQLite store backed by `node:sqlite` `DatabaseSync`.
 * Coordinates single-transaction multi-repository commits with `BEGIN IMMEDIATE` and nested savepoints.
 */
export function openNodeSqliteStore(
  path: string,
  options: NodeSqliteStoreOptions = {},
): SqliteStore {
  if (path !== ":memory:") {
    const parent = dirname(path);
    if (options.privateDir) {
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      assertPrivateStateDirectory(parent);
    } else {
      mkdirSync(parent, { recursive: true });
    }
  }

  const db = new DatabaseSync(path);
  const busyTimeoutMs = options.busyTimeoutMs ?? 5000;
  db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))};`);
  db.exec("PRAGMA foreign_keys = ON;");
  if (path !== ":memory:" && options.wal !== false) {
    db.exec("PRAGMA journal_mode = WAL;");
  }

  const executor = createNodeExecutor(db);
  let txDepth = 0;
  let savepointSeq = 0;

  return {
    driver: "node",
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
      if (txDepth === 0) {
        db.exec("BEGIN IMMEDIATE");
        txDepth = 1;
        try {
          const result = fn(executor);
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        } finally {
          txDepth = 0;
        }
      }

      const savepoint = `sigo_sp_${++savepointSeq}`;
      db.exec(`SAVEPOINT ${savepoint}`);
      txDepth += 1;
      try {
        const result = fn(executor);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        throw error;
      } finally {
        txDepth -= 1;
      }
    },
    close(): void {
      db.close();
    },
  };
}
