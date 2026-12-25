import { lstatSync, realpathSync, rmSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { dailyCoreSocket } from "./dev-core.ts";
import { devStateDirectory } from "./dev-environment.ts";
import { databasesOf } from "./state-namespaces.ts";

// `pnpm dev --reset-state` (SIGO-1162) deletes databases of this worktree's own instance. The caller chooses a profile and
// namespaces, never a path, and every doubt about the target or its users is a refusal.

/** The Host daemon holds a write transaction on this file for as long as it runs (`InstanceLock`). */
const INSTANCE_LOCK = "instance.lock";

const SQLITE_BUSY = 5;

/** The database itself comes last, so an interrupted reset never leaves it without its log. */
const DATABASE_SUFFIXES = ["-wal", "-shm", "-journal", ""] as const;

export class StateResetRefused extends Error {}

export interface StateReset {
  readonly root: string;
  readonly profile: "default" | "login";
  readonly namespaces: readonly string[];
  /** Directories that must stay untouched even if this worktree is inside or around them. */
  readonly protectedDirectories: readonly string[];
}

/** State of the installed Host daemon and of the daily core. */
export function installedStateDirectories(env: NodeJS.ProcessEnv = process.env): string[] {
  const homes = new Set([env["HOME"] || homedir(), userInfo().homedir]);
  return [...homes]
    .flatMap((home) => [join(home, ".sigo-host"), dirname(dailyCoreSocket({ HOME: home }))])
    .concat(dirname(dailyCoreSocket(env)));
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch (error: unknown) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

function contains(directory: string, path: string): boolean {
  return (
    path === directory || path.startsWith(directory.endsWith(sep) ? directory : directory + sep)
  );
}

/** The real state directory of the instance, or undefined when it has none yet. */
function instanceDirectory(reset: StateReset): string | undefined {
  const named = devStateDirectory(reset.root, reset.profile);
  const real = realPath(named);
  if (!real) return undefined;
  const expected = join(realpathSync.native(reset.root), relative(reset.root, named));
  if (real !== expected)
    throw new StateResetRefused(
      `${named} leads through a symlink to ${real}, which is outside this instance.`,
    );
  for (const directory of reset.protectedDirectories) {
    const guarded = realPath(directory);
    if (guarded && (contains(guarded, real) || contains(real, guarded)))
      throw new StateResetRefused(`${real} overlaps the protected directory ${guarded}.`);
  }
  return real;
}

/** Whether the file exists. Anything but a regular file is refused, so that no link is followed. */
function regularFileExists(path: string): boolean {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats && !stats.isFile()) throw new StateResetRefused(`${path} is not a regular file.`);
  return stats !== undefined;
}

function databaseExists(path: string): boolean {
  return DATABASE_SUFFIXES.map((suffix) => regularFileExists(path + suffix)).includes(true);
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && "errcode" in error && error.errcode === SQLITE_BUSY;
}

function lockHolder(lock: DatabaseSync): string {
  try {
    const row = lock.prepare("SELECT pid FROM holder").get();
    return row ? ` (pid ${String(row["pid"])})` : "";
  } catch {
    // The PID only makes the message more useful.
    return "";
  }
}

/** Run `action` while no Host daemon runs on this directory and none can start. */
function withInstanceLock<T>(directory: string, action: () => T): T {
  const path = join(directory, INSTANCE_LOCK);
  databaseExists(path);
  const lock = new DatabaseSync(path, { timeout: 0 });
  try {
    try {
      lock.exec("BEGIN IMMEDIATE");
    } catch (error: unknown) {
      throw new StateResetRefused(
        isBusy(error)
          ? `The Host daemon of this instance is running${lockHolder(lock)}. Press Ctrl+C in its pnpm dev, then try again.`
          : `Could not lock ${path}: ${String(error)}`,
      );
    }
    try {
      return action();
    } finally {
      lock.exec("ROLLBACK");
    }
  } finally {
    lock.close();
  }
}

/**
 * A Bot Runtime can outlive a killed daemon. SQLite leaves WAL mode only when no other connection is open, and that is
 * the check: the file is deleted next, so its journal mode no longer matters, and every open sets WAL again.
 */
function assertUnused(path: string): void {
  if (!regularFileExists(path)) return;
  try {
    const database = new DatabaseSync(path, { timeout: 0 });
    try {
      database.exec("PRAGMA journal_mode = DELETE");
    } finally {
      database.close();
    }
  } catch (error: unknown) {
    throw new StateResetRefused(
      isBusy(error)
        ? `${path} is in use by another process. Stop that process, then try again.`
        : `Could not check that ${path} is unused (${String(error)}). Delete it yourself if no process uses it.`,
    );
  }
}

/** Delete the databases that hold `namespaces` and return their paths. Nothing is deleted when one is refused. */
export function resetState(reset: StateReset): string[] {
  const databases = databasesOf(reset.namespaces);
  if (!databases) throw new StateResetRefused("Unknown state namespace.");
  const directory = instanceDirectory(reset);
  if (!directory) return [];
  return withInstanceLock(directory, () => {
    const paths = databases.map(({ file }) => join(directory, file)).filter(databaseExists);
    for (const path of paths) assertUnused(path);
    for (const path of paths)
      for (const suffix of DATABASE_SUFFIXES) rmSync(path + suffix, { force: true });
    return paths;
  });
}
