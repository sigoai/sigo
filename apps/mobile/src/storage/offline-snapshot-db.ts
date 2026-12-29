import {
  offlineSnapshotBytes,
  offlineSnapshotKey,
  offlineSnapshotTtl,
  type OfflineSnapshotScope,
} from "@sigo/state";
import { AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, getItemAsync, setItemAsync } from "expo-secure-store";
import type { SQLiteDatabase } from "expo-sqlite";

const DATABASE = "sigo-offline-snapshots.db";
const KEY = "sigo.offline-snapshots.database.v1";
const MAX_CONVERSATIONS = 20;
const MAX_CONVERSATION_BYTES = 2 * 1024 * 1024;
let database: SQLiteDatabase | undefined;
let pending: Promise<unknown> = Promise.resolve();

function serialized<T>(work: () => Promise<T>): Promise<T> {
  const result = pending.then(work);
  pending = result.catch(() => {});
  return result;
}

async function open(create: boolean): Promise<SQLiteDatabase | undefined> {
  if (database) return database;
  const keyOptions = { keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
  let key = await getItemAsync(KEY, keyOptions);
  if (!key && create) {
    const { getRandomBytesAsync } = await import("expo-crypto");
    key = Array.from(await getRandomBytesAsync(32), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    await setItemAsync(KEY, key, keyOptions);
  }
  if (!key) return undefined;
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("The Offline snapshot key is invalid.");
  const { openDatabaseAsync } = await import("expo-sqlite");
  const next = await openDatabaseAsync(DATABASE);
  try {
    const cipher = await next.getFirstAsync<{ cipher_version?: string }>("PRAGMA cipher_version");
    if (!cipher?.cipher_version) throw new Error("Encrypted SQLite is unavailable.");
    await next.execAsync(`PRAGMA key = "x'${key}'";`);
    await next.execAsync(
      "CREATE TABLE IF NOT EXISTS snapshot (key TEXT PRIMARY KEY, origin TEXT NOT NULL, account TEXT NOT NULL, environment TEXT NOT NULL, topic TEXT NOT NULL, encoded TEXT NOT NULL, bytes INTEGER NOT NULL, saved INTEGER NOT NULL); " +
        "CREATE INDEX IF NOT EXISTS snapshot_scope ON snapshot (origin, account, environment); " +
        "CREATE TABLE IF NOT EXISTS task_reply (origin TEXT NOT NULL, session TEXT NOT NULL, workspace TEXT NOT NULL, task TEXT NOT NULL, thread TEXT NOT NULL, encoded TEXT NOT NULL, PRIMARY KEY (origin, session, workspace, task, thread)); " +
        "CREATE TABLE IF NOT EXISTS task_snapshot (origin TEXT NOT NULL, session TEXT NOT NULL, workspace TEXT NOT NULL, task TEXT NOT NULL, encoded TEXT NOT NULL, saved INTEGER NOT NULL, PRIMARY KEY (origin, session, workspace, task));",
    );
    const version = await next.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
    if (version?.user_version === 0) {
      // Existing rows are all Tasks. Prefix their IDs before adding Document threads.
      await next.execAsync(`BEGIN;
        UPDATE task_reply SET task = 'task:' || task;
        UPDATE task_snapshot SET task = 'task:' || task;
        PRAGMA user_version = 1;
        COMMIT;`);
    }
    database = next;
    return next;
  } catch (error) {
    await next.closeAsync();
    throw error;
  }
}

export function withTaskStorage<T>(create: boolean, work: (db: SQLiteDatabase) => Promise<T>) {
  return serialized(async () => {
    const db = await open(create);
    if (db) return work(db);
    if (create) throw new Error("Encrypted storage is unavailable.");
    return undefined;
  });
}

export function readMobileOfflineSnapshot(scope: OfflineSnapshotScope, topic: string) {
  return serialized(async () => {
    const db = await open(false);
    const row = await db?.getFirstAsync<{ encoded: string }>(
      "SELECT encoded FROM snapshot WHERE key = ?",
      offlineSnapshotKey(scope, topic),
    );
    return row?.encoded;
  });
}

export function writeMobileOfflineSnapshot(
  scope: OfflineSnapshotScope,
  topic: string,
  encoded: string,
) {
  return serialized(async () => {
    const db = await open(true);
    if (!db) return;
    await db.withTransactionAsync(async () => {
      const now = Date.now();
      await db.runAsync("DELETE FROM snapshot WHERE saved <= ?", now - offlineSnapshotTtl);
      await db.runAsync(
        "INSERT OR REPLACE INTO snapshot (key, origin, account, environment, topic, encoded, bytes, saved) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        offlineSnapshotKey(scope, topic),
        scope.origin,
        scope.accountId,
        scope.environmentId,
        topic,
        encoded,
        offlineSnapshotBytes(encoded),
        now,
      );
      const family = topic.startsWith("conversation:")
        ? { pattern: "conversation:%", count: MAX_CONVERSATIONS, bytes: MAX_CONVERSATION_BYTES }
        : topic.startsWith("explainer:")
          ? { pattern: "explainer:%", count: 8, bytes: 64 * 1024 * 1024 }
          : undefined;
      if (!family) return;
      const rows = await db.getAllAsync<{ key: string; bytes: number }>(
        "SELECT key, bytes FROM snapshot WHERE origin = ? AND account = ? AND topic LIKE ? ORDER BY saved DESC, key",
        scope.origin,
        scope.accountId,
        family.pattern,
      );
      let bytes = 0;
      for (const [index, row] of rows.entries()) {
        bytes += row.bytes;
        if (index >= family.count || bytes > family.bytes)
          await db.runAsync("DELETE FROM snapshot WHERE key = ?", row.key);
      }
    });
  });
}

export function deleteMobileOfflineSnapshot(scope: OfflineSnapshotScope, topic: string) {
  return serialized(async () => {
    const db = await open(false);
    await db?.runAsync("DELETE FROM snapshot WHERE key = ?", offlineSnapshotKey(scope, topic));
  });
}

export function eraseMobileOfflineSnapshots(scope: { origin: string; environmentId?: string }) {
  return serialized(async () => {
    const db = await open(false);
    if (!db) return;
    if (scope.environmentId)
      await db.runAsync(
        "DELETE FROM snapshot WHERE origin = ? AND environment = ?",
        scope.origin,
        scope.environmentId,
      );
    else {
      await db.runAsync("DELETE FROM snapshot WHERE origin = ?", scope.origin);
      await db.runAsync("DELETE FROM task_reply WHERE origin = ?", scope.origin);
      await db.runAsync("DELETE FROM task_snapshot WHERE origin = ?", scope.origin);
    }
  });
}
