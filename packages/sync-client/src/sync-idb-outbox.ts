import type { IDBPDatabase } from "idb";

import { OUTBOX_STORE, storedOutboxRecordSchema } from "./sync-idb-schema.ts";

/** Storage adapter shape compatible with `@tanstack/offline-transactions` `StorageAdapter`. */
export interface SyncOutboxStorageAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  setIfAbsent(key: string, value: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

export function createOutboxStorage(getDb: () => Promise<IDBPDatabase>): SyncOutboxStorageAdapter {
  return {
    async get(key: string): Promise<string | null> {
      const db = await getDb();
      const raw: unknown = await db.get(OUTBOX_STORE, key);
      if (raw === undefined) return null;
      const parsed = storedOutboxRecordSchema.safeParse(raw);
      return parsed.success ? parsed.data.value : null;
    },
    async set(key: string, value: string): Promise<void> {
      const db = await getDb();
      await db.put(OUTBOX_STORE, { key, value });
    },
    async setIfAbsent(key: string, value: string): Promise<boolean> {
      const db = await getDb();
      const tx = db.transaction(OUTBOX_STORE, "readwrite");
      const exists = await tx.store.getKey(key);
      if (exists === undefined) await tx.store.add({ key, value });
      await tx.done;
      return exists === undefined;
    },
    async delete(key: string): Promise<void> {
      const db = await getDb();
      await db.delete(OUTBOX_STORE, key);
    },
    async keys(): Promise<string[]> {
      const db = await getDb();
      const allKeys = await db.getAllKeys(OUTBOX_STORE);
      return allKeys.filter((key): key is string => typeof key === "string");
    },
    async clear(): Promise<void> {
      const db = await getDb();
      await db.clear(OUTBOX_STORE);
    },
  };
}
