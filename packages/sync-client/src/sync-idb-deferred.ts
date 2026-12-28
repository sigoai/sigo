import type { IDBPDatabase } from "idb";

import {
  BY_COLLECTION_INDEX,
  BY_PARTITION_INDEX,
  BY_ROW_INDEX,
  BY_WAITING_INDEX,
  META_DEFERRED_PREFIX,
  META_SNAPSHOT_PREFIX,
  META_STATE_KEY,
  META_STORE,
  ROWS_STORE,
  isPlainRecord,
  partitionKey,
  rowKeyOf,
  rowPrimaryKey,
  rowsOfRecord,
  storedDeferredChunkSchema,
  storedDeferredSchema,
  storedRowRecordSchema,
} from "./sync-idb-schema.ts";
import type { SyncReplicaWriter } from "./sync-idb-writer.ts";
import type { SyncPartitionRows, SyncPartitionStorage } from "./sync-partition-storage.ts";
import { readRowId, SyncRowError } from "./sync-row-error.ts";

// Persistence of the collections that a first view does not need (ADR-0112). Each arriving chunk is a
// record of its own, and a page reads only the records with rows of its partition.

/** Generic in its key type, because Workers have no DOM types. */
interface MetaStoreWriter<Key> {
  getAllKeys(): Promise<Key[]>;
  delete(key: Key): Promise<void>;
}

interface RowsReader {
  getAll(): Promise<unknown[]>;
  index(name: string): { getAll(collection: string): Promise<unknown[]> };
}

/**
 * Reads the changes stored after the snapshot. With deferred collections, only those of the
 * collections in the first view: reading the others would delay the first paint.
 */
export async function readFirstViewRows(
  rowsStore: RowsReader,
  firstView: readonly string[] | undefined,
): Promise<unknown[]> {
  if (!firstView) return rowsStore.getAll();
  const index = rowsStore.index(BY_COLLECTION_INDEX);
  const rows = await Promise.all(firstView.map((collection) => index.getAll(collection)));
  return rows.flat();
}

function chunkKey(index: number): string {
  return `${META_DEFERRED_PREFIX}${String(index)}`;
}

function parseChange(collection: string, raw: unknown): unknown {
  const row = storedRowRecordSchema.safeParse(raw);
  if (!row.success) throw new SyncRowError(collection, readRowId(raw), row.error);
  return row.data.op === "delete" ? null : row.data.item;
}

function parseChunk(raw: unknown): SyncPartitionRows {
  const chunk = storedDeferredChunkSchema.safeParse(raw);
  if (!chunk.success) throw new SyncRowError(null, null, chunk.error);
  return chunk.data;
}

export function createDeferredStorage(
  getDb: () => Promise<IDBPDatabase>,
  writer: SyncReplicaWriter,
): SyncPartitionStorage & {
  /** Drops the records of the previous snapshot in the transaction that replaces it. */
  readonly clear: <Key>(metaStore: MetaStoreWriter<Key>) => Promise<void>;
} {
  let chunks = 0;

  /** Chunks must not mix with those of a snapshot that is still there, because this one failed. */
  function requireWhole(): void {
    if (writer.isBehind()) throw new Error("A part of this snapshot was not stored.");
  }

  return {
    async readPartition(partition, collections) {
      const tx = (await getDb()).transaction([META_STORE, ROWS_STORE], "readonly");
      const meta = tx.objectStore(META_STORE);
      const changes = tx.objectStore(ROWS_STORE);
      const [state, waiting, ...parts] = await Promise.all([
        meta.get(META_STATE_KEY) as Promise<unknown>,
        // Every other change has taken its earlier row out of the chunks.
        changes.index(BY_WAITING_INDEX).getAllKeys(),
        ...collections.map(async (collection) => {
          const key = partitionKey(collection, partition);
          const [stored, changed]: [unknown[], unknown[]] = await Promise.all([
            meta.index(BY_PARTITION_INDEX).getAll(key),
            changes.index(BY_PARTITION_INDEX).getAll(key),
          ]);
          return { collection, stored, changed };
        }),
      ]);
      const replaced = new Set<unknown>(waiting);
      const rows = parts.map(({ collection, stored, changed }) => ({
        collection,
        items: [
          ...stored
            .flatMap((raw) => parseChunk(raw).items)
            .filter((item) => !replaced.has(rowKeyOf(collection, item))),
          ...changed.map((raw) => parseChange(collection, raw)).filter((item) => item !== null),
        ],
      }));
      const { deferred } = isPlainRecord(state) ? state : {};
      return { rows, isComplete: storedDeferredSchema.safeParse(deferred).success };
    },

    async readRow(collection, id) {
      const tx = (await getDb()).transaction([META_STORE, ROWS_STORE], "readonly");
      const pk = rowPrimaryKey(collection, id);
      const [change, chunk]: unknown[] = await Promise.all([
        tx.objectStore(ROWS_STORE).get(pk),
        tx.objectStore(META_STORE).index(BY_ROW_INDEX).get(pk),
      ]);
      if (change !== undefined) return parseChange(collection, change);
      return chunk && parseChunk(chunk).items.find((item) => readRowId(item) === id);
    },

    async saveChunk({ collection, items, partitions }) {
      const key = chunkKey(chunks);
      chunks += 1;
      await writer.write(async (tx) => {
        requireWhole();
        await tx.objectStore(META_STORE).put({
          key,
          ...rowsOfRecord(collection, items),
          partitions: partitions.map((partition) => partitionKey(collection, partition)),
        });
      });
    },

    async finish(collections) {
      await writer.write(async (tx) => {
        requireWhole();
        const meta = tx.objectStore(META_STORE);
        const state: unknown = await meta.get(META_STATE_KEY);
        if (isPlainRecord(state))
          await meta.put({ ...state, deferred: { collections: [...collections] } });
      });
    },

    async clear(metaStore) {
      chunks = 0;
      const keys = (await metaStore.getAllKeys()).filter(
        (key) =>
          typeof key === "string" &&
          [META_DEFERRED_PREFIX, META_SNAPSHOT_PREFIX].some((prefix) => key.startsWith(prefix)),
      );
      await Promise.all(keys.map((key) => metaStore.delete(key)));
    },
  };
}
