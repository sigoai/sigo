import type { DurableObjectSqliteStorage } from "@sigo/sqlite-store";

export function adaptSyncStorage(storage: DurableObjectStorage): DurableObjectSqliteStorage {
  return {
    sql: { exec: (query, ...bindings) => storage.sql.exec(query, ...bindings) },
    transactionSync: (closure) => storage.transactionSync(closure),
  };
}

export function durableSyncAlarmScheduler(storage: DurableObjectStorage): {
  setAlarm(atMs: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  getAlarm(): Promise<number | null>;
} {
  return {
    // A migration uses zero for due work. Durable Objects require a positive alarm time.
    setAlarm: (atMs) => storage.setAlarm(atMs === 0 ? Date.now() : atMs),
    deleteAlarm: () => storage.deleteAlarm(),
    getAlarm: () => storage.getAlarm(),
  };
}
