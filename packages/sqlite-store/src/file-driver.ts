import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import type { SqliteExecutor, SqliteStore } from "./types.ts";

/** Options for opening a local SQLite database. */
export interface FileSqliteStoreOptions {
  /** Create a private parent directory and verify its permissions (default false). */
  readonly privateDir?: boolean;
  /** Busy timeout in milliseconds (default 5000). */
  readonly busyTimeoutMs?: number;
  /** Enable WAL journal mode for file-backed databases (default true). */
  readonly wal?: boolean;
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

export function openFileSqliteStore(
  driver: "node" | "bun",
  path: string,
  options: FileSqliteStoreOptions,
  open: () => SqliteExecutor & { close: () => void },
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

  const { close, ...executor } = open();
  try {
    const busyTimeoutMs = options.busyTimeoutMs ?? 5000;
    executor.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))};`);
    executor.exec("PRAGMA foreign_keys = ON;");
    if (path !== ":memory:" && options.wal !== false) {
      executor.exec("PRAGMA journal_mode = WAL;");
    }
  } catch (error) {
    close();
    throw error;
  }

  let txDepth = 0;
  let savepointSeq = 0;

  return {
    ...executor,
    driver,
    close,
    transaction<T>(fn: (tx: SqliteExecutor) => T): T {
      if (txDepth === 0) {
        executor.exec("BEGIN IMMEDIATE");
        txDepth = 1;
        try {
          const result = fn(executor);
          executor.exec("COMMIT");
          return result;
        } catch (error) {
          executor.exec("ROLLBACK");
          throw error;
        } finally {
          txDepth = 0;
        }
      }

      const savepoint = `sigo_sp_${++savepointSeq}`;
      executor.exec(`SAVEPOINT ${savepoint}`);
      txDepth += 1;
      try {
        const result = fn(executor);
        executor.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        executor.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        executor.exec(`RELEASE SAVEPOINT ${savepoint}`);
        throw error;
      } finally {
        txDepth -= 1;
      }
    },
  };
}
