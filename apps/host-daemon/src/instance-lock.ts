import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

import {
  hostDaemonHolderSchema,
  type HostDaemonHolder,
  type HostDaemonLauncher,
} from "@sigo/environment/contract";
import { z } from "zod";

// Single-instance lock for the state directory. Uses a SQLite (WAL) write lock for mutual exclusion:
// the holder keeps a write transaction open for its entire lifetime, released by the OS on exit or crash
// without relying on PID checks for leftovers. Readers in WAL mode are not blocked by the write lock,
// so a contender can still read the committed holder record.

export interface InstanceLock {
  /** Holder record written by this process (reported to Local owner by `/api/companion`). */
  readonly holder: HostDaemonHolder;
  /** Delete the holder record and release the lock; idempotent. */
  release(): void;
}

// Older installations use this filename. Both versions must acquire the same SQLite write lock.
const LOCK_FILE = "companion.lock";
const ATTEMPTS = 40;
const RETRY_MS = 50;

type Attempt =
  | { kind: "acquired"; lock: InstanceLock }
  | { kind: "held"; holder: HostDaemonHolder }
  | { kind: "retry" };

/** Row in the holder table: column names match table schema; narrowed after reading to holder plus attempt ID. */
const holderRowSchema = z
  .object({
    host: hostDaemonHolderSchema.shape.host,
    pid: hostDaemonHolderSchema.shape.pid,
    started_at: hostDaemonHolderSchema.shape.startedAt,
    attempt: z.string(),
  })
  .transform(({ started_at: startedAt, ...holder }) => ({ ...holder, startedAt }));

/** Read the holder record; returns undefined if the row is missing or has invalid fields. */
function readHolder(database: DatabaseSync): (HostDaemonHolder & { attempt: string }) | undefined {
  try {
    const row = database
      .prepare("SELECT host, pid, started_at, attempt FROM holder WHERE singleton = 1")
      .get();
    const holder = holderRowSchema.safeParse(row);
    return holder.success ? holder.data : undefined;
  } catch {
    // Table not created yet or WAL recovery in progress: treat as temporarily unreadable so caller retries.
    return;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    // EPERM: process exists, owned by another user.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function isBusy(error: unknown): boolean {
  return (
    error instanceof Error &&
    "errcode" in error &&
    typeof error.errcode === "number" &&
    // SQLITE_BUSY, SQLITE_LOCKED, and their extended result codes.
    ((error.errcode & 0xff) === 5 || (error.errcode & 0xff) === 6)
  );
}

function open(stateDirectory: string): DatabaseSync {
  const database = new DatabaseSync(join(stateDirectory, LOCK_FILE));
  database.exec("PRAGMA busy_timeout = 0");
  return database;
}

/**
 * Read the holder when the write lock cannot be acquired. A process that just grabbed the lock may not have committed its record yet,
 * so reading a prior (dead) process or this attempt's own record requires waiting briefly and retrying.
 */
function heldBy(database: DatabaseSync, ownAttempt?: string): Attempt {
  const holder = readHolder(database);
  if (!holder || holder.attempt === ownAttempt || !isAlive(holder.pid)) return { kind: "retry" };
  return {
    kind: "held",
    holder: { host: holder.host, pid: holder.pid, startedAt: holder.startedAt },
  };
}

function tryAcquire(database: DatabaseSync, host: HostDaemonLauncher): Attempt {
  try {
    database.exec("PRAGMA journal_mode = WAL");
    database.exec("BEGIN IMMEDIATE");
  } catch (error: unknown) {
    if (isBusy(error)) return heldBy(database);
    throw error;
  }
  const attempt = randomUUID();
  database.exec(`
    CREATE TABLE IF NOT EXISTS holder (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      host TEXT NOT NULL, pid INTEGER NOT NULL, started_at INTEGER NOT NULL, attempt TEXT NOT NULL
    )
  `);
  const holder: HostDaemonHolder = { host, pid: process.pid, startedAt: Date.now() };
  database
    .prepare("INSERT OR REPLACE INTO holder VALUES (1, ?, ?, ?, ?)")
    .run(holder.host, holder.pid, holder.startedAt, attempt);
  // Commit the record first so others can read it, then reacquire and hold the write lock; if another process grabs it first, treat it as held.
  database.exec("COMMIT");
  try {
    database.exec("BEGIN IMMEDIATE");
  } catch (error: unknown) {
    if (isBusy(error)) return heldBy(database, attempt);
    throw error;
  }
  let released = false;
  return {
    kind: "acquired",
    lock: {
      holder,
      release() {
        if (released) return;
        released = true;
        try {
          database.prepare("DELETE FROM holder WHERE attempt = ?").run(attempt);
          database.exec("COMMIT");
        } finally {
          // Close the database even if DELETE or COMMIT fails: closing the connection rolls back the transaction and releases the write lock.
          database.close();
        }
      },
    },
  };
}

/** Acquire the single-instance lock for the state directory; returns the existing live holder if already held. The state directory must exist. */
export async function acquireInstanceLock(
  stateDirectory: string,
  host: HostDaemonLauncher,
): Promise<{ kind: "acquired"; lock: InstanceLock } | { kind: "held"; holder: HostDaemonHolder }> {
  const database = open(stateDirectory);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    let result: Attempt;
    try {
      result = tryAcquire(database, host);
    } catch (error: unknown) {
      database.close();
      throw error;
    }
    if (result.kind === "acquired") return result;
    if (result.kind === "held") {
      database.close();
      return result;
    }
    await sleep(RETRY_MS);
  }
  database.close();
  throw new Error(
    "The computer service is already running, but its process could not be identified.",
  );
}

/**
 * Run an offline operation under the same write lock as the Host daemon.
 * Offline operations publish no holder, so daemon contenders wait for the lock.
 */
export async function runWithOfflineInstanceLock<T>(
  stateDirectory: string,
  run: () => T | Promise<T>,
): Promise<{ kind: "offline"; value: T } | { kind: "held" }> {
  const database = open(stateDirectory);
  try {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      let acquired = false;
      try {
        database.exec("BEGIN IMMEDIATE");
        acquired = true;
      } catch (error) {
        if (!isBusy(error)) throw error;
      }
      if (acquired) return { kind: "offline", value: await run() };
      if (heldBy(database).kind === "held") return { kind: "held" };
      await sleep(RETRY_MS);
    }
    throw new Error(
      "The computer service is already running, but its process could not be identified.",
    );
  } finally {
    database.close();
  }
}

/** Current holder, or undefined if no Host daemon is running. Read-only; does not acquire the lock. */
export async function readInstanceHolder(
  stateDirectory: string,
  { waitForHolder = true }: { waitForHolder?: boolean } = {},
): Promise<HostDaemonHolder | undefined> {
  if (!existsSync(join(stateDirectory, LOCK_FILE))) return;
  const database = open(stateDirectory);
  try {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      try {
        database.exec("BEGIN IMMEDIATE");
        database.exec("ROLLBACK");
        return;
      } catch (error: unknown) {
        if (!isBusy(error)) throw error;
      }
      const result = heldBy(database);
      if (result.kind === "held") return result.holder;
      if (!waitForHolder) return;
      await sleep(RETRY_MS);
    }
    throw new Error(
      "The computer service is already running, but its process could not be identified.",
    );
  } finally {
    database.close();
  }
}
