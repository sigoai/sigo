import type { IDBPDatabase } from "idb";

import { META_STORE, OUTBOX_STORE, storedOutboxRecordSchema } from "./sync-idb-schema.ts";
import type { SyncReplicaTransaction } from "./sync-idb-writer.ts";

/** Storage adapter shape compatible with `@tanstack/offline-transactions` `StorageAdapter`. */
export interface SyncOutboxStorageAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  setIfAbsent(key: string, value: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

export function createOutboxStorage(
  getDb: () => Promise<IDBPDatabase>,
  guard: (tx: SyncReplicaTransaction) => Promise<void>,
): SyncOutboxStorageAdapter {
  async function startWrite() {
    const db = await getDb();
    const tx = db.transaction<string[], "readwrite">([META_STORE, OUTBOX_STORE], "readwrite");
    tx.done.catch(() => undefined);
    await guard(tx);
    return tx;
  }
  return {
    async get(key: string): Promise<string | null> {
      const db = await getDb();
      const raw: unknown = await db.get(OUTBOX_STORE, key);
      if (raw === undefined) return null;
      const parsed = storedOutboxRecordSchema.safeParse(raw);
      return parsed.success ? parsed.data.value : null;
    },
    async set(key: string, value: string): Promise<void> {
      const tx = await startWrite();
      await tx.objectStore(OUTBOX_STORE).put({ key, value });
      await tx.done;
    },
    async setIfAbsent(key: string, value: string): Promise<boolean> {
      const tx = await startWrite();
      const exists = await tx.objectStore(OUTBOX_STORE).getKey(key);
      if (exists === undefined) await tx.objectStore(OUTBOX_STORE).add({ key, value });
      await tx.done;
      return exists === undefined;
    },
    async delete(key: string): Promise<void> {
      const tx = await startWrite();
      await tx.objectStore(OUTBOX_STORE).delete(key);
      await tx.done;
    },
    async keys(): Promise<string[]> {
      const db = await getDb();
      const allKeys = await db.getAllKeys(OUTBOX_STORE);
      return allKeys.filter((key): key is string => typeof key === "string");
    },
    async clear(): Promise<void> {
      const tx = await startWrite();
      await tx.objectStore(OUTBOX_STORE).clear();
      await tx.done;
    },
  };
}
