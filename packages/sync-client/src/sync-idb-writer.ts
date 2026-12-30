import type { IDBPDatabase, IDBPTransaction } from "idb";

import { META_STORE, ROWS_STORE } from "./sync-idb-schema.ts";

// The stored cursor says that everything up to it is stored: the next start asks the Service only for
// what came later. A write that is lost must therefore hold the cursor back for all that follow it.

export type SyncReplicaTransaction = IDBPTransaction<unknown, string[], "readwrite">;

export interface SyncReplicaWriter {
  /**
   * Writes a part of the replica, all of it or nothing. When one write fails, `isBehind` stays true
   * until `write` stores a whole snapshot, which needs nothing from before.
   */
  write(
    task: (tx: SyncReplicaTransaction) => Promise<void>,
    options?: { readonly startsOver: boolean },
  ): Promise<void>;
  /** Whether something is missing from what this device stored. The cursor must not move then. */
  isBehind(): boolean;
}

/** Runs a task on the rows of the replica in one transaction: all of it is stored, or nothing. */
export async function writeReplica(
  db: IDBPDatabase,
  task: (tx: SyncReplicaTransaction) => Promise<void>,
): Promise<void> {
  // Without DOM types, as in the Service, the mode would be inferred as any string.
  const tx = db.transaction<string[], "readwrite">([META_STORE, ROWS_STORE], "readwrite");
  // It can end while the task still waits for something else.
  tx.done.catch(() => undefined);
  try {
    await task(tx);
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // The failure has ended it already.
    }
    throw error;
  }
  await tx.done;
}

/**
 * Another tab that takes over reads the stored cursor and gets the rest from the Service, and so does the
 * next start. Only the connection that lost a write goes on without it, so this is kept in memory.
 */
export function createReplicaWriter(
  getDb: () => Promise<IDBPDatabase>,
  guard: (tx: SyncReplicaTransaction) => Promise<void>,
): SyncReplicaWriter {
  let behind = false;

  return {
    isBehind: () => behind,
    async write(task, { startsOver } = { startsOver: false }) {
      try {
        await writeReplica(await getDb(), async (tx) => {
          await guard(tx);
          await task(tx);
        });
        if (startsOver) behind = false;
      } catch (error) {
        behind = true;
        throw error;
      }
    },
  };
}
