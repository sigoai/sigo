import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { assertPrivateStateDirectory } from "@sigo/sqlite-store";

// Opening and migrating access.sqlite, plus shared token hashing, transactions, and session writes across stores.

export const SESSION_LIFETIME_SECONDS: number = 8 * 60 * 60;
/** Write granularity for last-active timestamps: at most one write per minute per device. */
const ACTIVITY_RESOLUTION_MS = 60 * 1000;

/** Value in `added_via` for devices paired via the legacy local flow; cleaned up on startup. */
const LEGACY_ADDITION = "invite";

/** Legacy `devices` tables only had `id`: add name, kind, addition method/time, last active time, and confirmed flag. Legacy rows are treated as confirmed. */
const DEVICE_COLUMNS = {
  name: "name TEXT",
  kind: "kind TEXT",
  added_via: `added_via TEXT NOT NULL DEFAULT '${LEGACY_ADDITION}'`,
  added_at: "added_at INTEGER",
  last_active_at: "last_active_at INTEGER",
  confirmed: "confirmed INTEGER NOT NULL DEFAULT 1",
} as const;

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Per-device rows in another context (e.g., push registrations) to delete in the same transaction
 * when revoking a device. That table lives in another SQLite file in the same state directory:
 * AccessStore attaches it as `name` and runs `DELETE FROM <name>.<table> WHERE <column> = <deviceId>`
 * during revocation (skipped if the table does not exist yet). Both files use rollback journal mode
 * so SQLite's super-journal guarantees atomic cross-file commits.
 */
export interface RevocationCascade {
  name: string;
  file: string;
  table: string;
  column: string;
}

const IDENTIFIER = /^[a-z_]+$/;
const REMOVE_LEGACY_INVITES = `
  DROP TABLE IF EXISTS invites;
  DELETE FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE added_via = '${LEGACY_ADDITION}');
  DELETE FROM devices WHERE added_via = '${LEGACY_ADDITION}';
`;

/** Access database filename in the state directory (WAL, journal, and sibling files share this prefix). */
export const ACCESS_DATABASE_FILE = "access.sqlite";

/** Count persisted devices without migrating the database or opening a second writer. */
export function readTrustedDeviceCount(directory: string): number {
  const path = join(directory, ACCESS_DATABASE_FILE);
  if (!existsSync(path)) return 0;
  assertPrivateStateDirectory(directory);
  using database = new DatabaseSync(path, { readOnly: true, timeout: 100 });
  if (
    !database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'devices'").get()
  )
    return 0;
  const count = database.prepare("SELECT count(*) AS count FROM devices").get()?.count;
  if (typeof count !== "number") throw new Error("Could not count trusted devices.");
  return count;
}

/** Validate existing trust state before handing ownership of the state directory to a new host. */
export function validateStoredDeviceTrust(directory: string): boolean {
  const path = join(directory, ACCESS_DATABASE_FILE);
  if (!existsSync(path)) return false;
  using database = new DatabaseSync(path, { readOnly: true });
  if (database.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok")
    throw new Error("The existing device trust store could not be validated.");
  if (!database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' LIMIT 1").get())
    return false;
  return database.prepare("SELECT 1 FROM devices LIMIT 1").get() !== undefined;
}

/** Open (creating and migrating as needed) access.sqlite in the state directory and attach cascading databases for revocation. */
export function openAccessDatabase(
  directory: string,
  cascades: readonly RevocationCascade[],
): DatabaseSync {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertPrivateStateDirectory(directory);
  const db = new DatabaseSync(join(directory, ACCESS_DATABASE_FILE));
  try {
    db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id), expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS used_grants (jti TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS revoked_devices (id TEXT PRIMARY KEY, revoked_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS access_policy (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1), policy TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pending_approvals (
      device_id TEXT PRIMARY KEY, session_digest TEXT NOT NULL UNIQUE, name TEXT, kind TEXT,
      code TEXT NOT NULL, requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, denied_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS pending_approval_links (
      session_digest TEXT PRIMARY KEY REFERENCES pending_approvals(session_digest) ON DELETE CASCADE,
      service TEXT NOT NULL, account_id TEXT NOT NULL, generation TEXT
    );
    CREATE TABLE IF NOT EXISTS add_device_tickets (
      digest TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, redeemed_at INTEGER, device_id TEXT
    );
  `);
    for (const { name, table, column } of cascades) {
      if (![name, table, column].every((part) => IDENTIFIER.test(part)) || name === "main")
        throw new Error("Invalid revocation cascade.");
    }
    for (const { name, file } of cascades) {
      db.prepare(`ATTACH DATABASE ? AS ${name}`).run(join(directory, file));
    }
    const existing = new Set(
      db
        .prepare("PRAGMA table_info(devices)")
        .all()
        .map(({ name }) => name),
    );
    for (const [column, definition] of Object.entries(DEVICE_COLUMNS)) {
      if (!existing.has(column)) db.exec(`ALTER TABLE devices ADD COLUMN ${definition}`);
    }
    // Legacy local-pairing data: drop the invites table; the local direct-connect entrypoint for
    // devices added that way no longer exists, so clear those devices and their sessions (they can
    // re-join via Account later).
    db.exec(REMOVE_LEGACY_INVITES);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Run migrations in a disposable directory and describe both stores Access writes atomically. */
export function checkAccessStorage(
  directory: string,
  cascades: readonly RevocationCascade[],
): string {
  using database = openAccessDatabase(directory, cascades);
  const schemas = ["main", ...cascades.map(({ name }) => name)].map((name) =>
    database.prepare(`SELECT type, name, sql FROM ${name}.sqlite_schema ORDER BY type, name`).all(),
  );
  return createHash("sha256")
    .update(JSON.stringify({ schemas, cascades, cleanup: REMOVE_LEGACY_INVITES }))
    .digest("hex");
}

/** Execute inside an IMMEDIATE transaction; rolls back on throw. */
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Record device last-active time at one-minute granularity. */
export function touchDevice(db: DatabaseSync, deviceId: string): void {
  const now = Date.now();
  db.prepare(
    "UPDATE devices SET last_active_at = ? WHERE id = ? AND (last_active_at IS NULL OR last_active_at <= ?)",
  ).run(now, deviceId, now - ACTIVITY_RESOLUTION_MS);
}

/** Create an AccessSession for a TrustedDevice (cleaning up expired sessions); returns undefined if the device does not exist. */
export function createSession(db: DatabaseSync, deviceId: string): string | undefined {
  const session = newToken();
  const now = Date.now();
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  const inserted = db
    .prepare("INSERT INTO sessions SELECT ?, id, ? FROM devices WHERE id = ?")
    .run(digest(session), now + SESSION_LIFETIME_SECONDS * 1000, deviceId);
  if (inserted.changes !== 1) return undefined;
  touchDevice(db, deviceId);
  return session;
}
