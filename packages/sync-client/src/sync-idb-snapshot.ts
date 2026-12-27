import type { IDBPTransaction } from "idb";

import {
  META_SNAPSHOT_KEY,
  META_SNAPSHOT_PREFIX,
  META_STATE_KEY,
  META_STORE,
  invalidRecord,
  isPlainRecord,
  storedDeferredChunkSchema,
  type StoredSnapshot,
} from "./sync-idb-schema.ts";
import { SyncRowError } from "./sync-row-error.ts";

// The rows that a first view needs, in records of a few hundred each. A record is small enough to write
// again when one of its rows has to leave the device, and few enough are read for a fast first paint.

const ROWS_PER_RECORD = 500;

type Rows = Record<string, readonly Record<string, unknown>[]>;

interface RecordWriter {
  put(value: unknown): Promise<unknown>;
}

function snapshotKey(index: number): string {
  return `${META_SNAPSHOT_PREFIX}${String(index)}`;
}

/** Writes the rows, reports where each part went, and returns what the state record says about them. */
export function writeSnapshot(
  store: RecordWriter,
  collections: Rows,
  onChunk: (key: string, collection: string, items: readonly unknown[]) => void = () => undefined,
): { readonly snapshot: StoredSnapshot; readonly written: Promise<unknown> } {
  const writes: Promise<unknown>[] = [];
  for (const [collection, rows] of Object.entries(collections)) {
    for (let start = 0; start < rows.length; start += ROWS_PER_RECORD) {
      const key = snapshotKey(writes.length);
      const items = rows.slice(start, start + ROWS_PER_RECORD);
      onChunk(key, collection, items);
      writes.push(store.put({ key, collection, items }));
    }
  }
  return {
    snapshot: { collections: Object.keys(collections), chunks: writes.length },
    written: Promise.all(writes),
  };
}

export function readSnapshotRecords(
  store: { get(key: string): Promise<unknown> },
  { chunks }: StoredSnapshot,
): Promise<unknown[]> {
  return Promise.all(Array.from({ length: chunks }, (_, index) => store.get(snapshotKey(index))));
}

/** Puts the records back together. A fast structural check stands in for 10,000 parses. */
export function joinSnapshot(
  { collections }: StoredSnapshot,
  records: readonly unknown[],
  onChunk: (key: string, collection: string, items: readonly unknown[]) => void,
): { readonly rows: Record<string, Record<string, unknown>[]>; readonly invalid: SyncRowError[] } {
  const rows: Record<string, Record<string, unknown>[]> = {};
  const invalid: SyncRowError[] = [];
  for (const name of collections) rows[name] = [];
  for (const [index, record] of records.entries()) {
    const parsed = storedDeferredChunkSchema.safeParse(record);
    if (!parsed.success) {
      invalid.push(new SyncRowError(null, null, parsed.error));
      continue;
    }
    const { collection, items } = parsed.data;
    const list = (rows[collection] ??= []);
    for (const item of items) {
      if (isPlainRecord(item)) list.push(item);
      else invalid.push(invalidRecord(collection, null, item));
    }
    onChunk(snapshotKey(index), collection, items);
  }
  return { rows, invalid };
}

/** Version 1 kept the whole first view in one record. Deferred rows had no partitions and load again. */
export async function convertSnapshotRecord(
  transaction: IDBPTransaction<unknown, string[], "versionchange">,
): Promise<void> {
  const store = transaction.objectStore(META_STORE);
  const [old, state]: unknown[] = await Promise.all([
    store.get(META_SNAPSHOT_KEY),
    store.get(META_STATE_KEY),
  ]);
  const collections = isPlainRecord(old) ? old["collections"] : undefined;
  if (!isPlainRecord(collections) || !isPlainRecord(state)) return;
  const rows: Rows = {};
  for (const [name, items] of Object.entries(collections)) {
    // Left out, a collection that cannot be read makes the client ask for the whole snapshot.
    if (Array.isArray(items) && items.every(isPlainRecord)) rows[name] = items;
  }
  const { deferred: _deferred, ...kept } = state;
  const { snapshot, written } = writeSnapshot(store, rows);
  await Promise.all([written, store.delete(META_SNAPSHOT_KEY), store.put({ ...kept, snapshot })]);
}
