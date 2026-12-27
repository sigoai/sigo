import type { IDBPDatabase } from "idb";

import type { SyncChangeRecord } from "./protocol.ts";
import {
  BY_COLLECTION_INDEX,
  BY_PARTITION_INDEX,
  META_DEFERRED_PREFIX,
  META_SNAPSHOT_PREFIX,
  META_STATE_KEY,
  META_STORE,
  ROWS_STORE,
  isPlainRecord,
  partitionKeys,
  rowPrimaryKey,
  storedDeferredChunkSchema,
  storedDeferredSchema,
  storedRowRecordSchema,
} from "./sync-idb-schema.ts";
import type { SupersededRows } from "./sync-idb-superseded.ts";
import { readRowId, SyncRowError } from "./sync-row-error.ts";

// Persistence of the collections that a first view does not need (ADR-0112). Each arriving chunk is
// a record of its own, so neither storing nor reading them holds the page for long.

/** Some rows of one deferred collection. */
export interface SyncDeferredRows {
  readonly collection: string;
  readonly items: readonly unknown[];
}

interface Partitioned {
  /** The partitions these rows belong to. Null stands for one that is not known. */
  readonly partitions?: readonly (string | null)[] | undefined;
}

export interface SyncDeltaInput extends Partitioned {
  readonly seq: number;
  readonly change: SyncChangeRecord;
}

export interface SyncDeferredStorage {
  /** Reads the rows of the collections that `loadInitialState` named as deferred, in parts. */
  read(): AsyncIterable<SyncDeferredRows>;
  /** Reads the records that hold the rows of one partition. Rows of others may come with them. */
  readPartition(
    partition: string,
    collections: readonly string[],
  ): Promise<readonly SyncDeferredRows[]>;
  saveChunk(input: SyncDeferredRows & Partitioned): Promise<void>;
  /** States that every chunk of these collections is stored. */
  finish(collections: readonly string[]): Promise<void>;
}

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

async function readStored(db: IDBPDatabase) {
  const state: unknown = await db.get(META_STORE, META_STATE_KEY);
  return storedDeferredSchema.safeParse(isPlainRecord(state) ? state["deferred"] : undefined).data;
}

function parseChanges(collection: string, rows: readonly unknown[]) {
  const keys: string[] = [];
  const items: unknown[] = [];
  for (const raw of rows) {
    const row = storedRowRecordSchema.safeParse(raw);
    if (!row.success) throw new SyncRowError(collection, readRowId(raw), row.error);
    keys.push(row.data.pk);
    if (row.data.op !== "delete" && row.data.item !== null) items.push(row.data.item);
  }
  return { keys, items };
}

function parseChunk(raw: unknown): SyncDeferredRows {
  const chunk = storedDeferredChunkSchema.safeParse(raw);
  if (!chunk.success) throw new SyncRowError(null, null, chunk.error);
  return chunk.data;
}

/** The rows of a chunk that have not changed since the snapshot. */
function unchangedRows(
  { collection, items }: SyncDeferredRows,
  changedKeys: ReadonlySet<unknown>,
): SyncDeferredRows {
  return {
    collection,
    items: items.filter(
      (item) => !changedKeys.has(rowPrimaryKey(collection, readRowId(item) ?? "")),
    ),
  };
}

export function createDeferredStorage(
  getDb: () => Promise<IDBPDatabase>,
  superseded: SupersededRows,
): SyncDeferredStorage & {
  /** Drops the records of the previous snapshot in the transaction that replaces it. */
  readonly clear: <Key>(metaStore: MetaStoreWriter<Key>) => Promise<void>;
} {
  let chunks = 0;

  return {
    async *read() {
      const db = await getDb();
      const stored = await readStored(db);
      if (!stored) return;

      const changedKeys = new Set<string>();
      const changes: SyncDeferredRows[] = [];
      for (const collection of stored.collections) {
        const { keys, items } = parseChanges(
          collection,
          await db.getAllFromIndex(ROWS_STORE, BY_COLLECTION_INDEX, collection),
        );
        for (const key of keys) {
          changedKeys.add(key);
          superseded.add(key);
        }
        changes.push({ collection, items });
      }
      for (let index = 0; index < stored.chunks; index += 1) {
        const raw: unknown = await db.get(META_STORE, chunkKey(index));
        // A new snapshot replaces the chunks while they are read. It brings every row itself.
        if (raw === undefined && !(await readStored(db))) return;
        const chunk = parseChunk(raw);
        superseded.locate(chunkKey(index), chunk.collection, chunk.items);
        yield unchangedRows(chunk, changedKeys);
      }
      superseded.complete();
      yield* changes;
    },

    async readPartition(partition, collections) {
      const tx = (await getDb()).transaction([META_STORE, ROWS_STORE], "readonly");
      const chunks = tx.objectStore(META_STORE).index(BY_PARTITION_INDEX);
      const rows = tx.objectStore(ROWS_STORE);
      const parts = await Promise.all(
        collections.map(async (collection) => {
          // A change whose partition was not known when it was stored may belong to this one.
          const keys = partitionKeys(collection, [partition, null]);
          const [changedKeys, stored, changed] = await Promise.all([
            rows.index(BY_COLLECTION_INDEX).getAllKeys(collection),
            Promise.all(keys.map((key): Promise<unknown[]> => chunks.getAll(key))),
            Promise.all(
              keys.map((key): Promise<unknown[]> => rows.index(BY_PARTITION_INDEX).getAll(key)),
            ),
          ]);
          const known = new Set<unknown>(changedKeys);
          const { items } = parseChanges(collection, changed.flat());
          return [
            ...stored.flat().map((raw) => unchangedRows(parseChunk(raw), known)),
            { collection, items },
          ];
        }),
      );
      return parts.flat();
    },

    async saveChunk({ collection, items, partitions }) {
      const db = await getDb();
      const key = chunkKey(chunks);
      chunks += 1;
      superseded.locate(key, collection, items);
      await db.put(META_STORE, {
        key,
        collection,
        items,
        partitions: partitionKeys(collection, partitions),
      });
    },

    async finish(collections) {
      const db = await getDb();
      const tx = db.transaction(META_STORE, "readwrite");
      const state: unknown = await tx.store.get(META_STATE_KEY);
      if (isPlainRecord(state)) {
        await tx.store.put({ ...state, deferred: { collections: [...collections], chunks } });
      }
      await tx.done;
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
