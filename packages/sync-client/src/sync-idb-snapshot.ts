import type { IDBPTransaction } from "idb";

import {
  META_SNAPSHOT_KEY,
  META_SNAPSHOT_PREFIX,
  META_STATE_KEY,
  META_STORE,
  invalidRecord,
  ROWS_STORE,
  isPlainRecord,
  rowKeyOf,
  rowsOfRecord,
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

/** Writes the rows and returns what the state record says about them. */
export function writeSnapshot(
  store: RecordWriter,
  collections: Rows,
): { readonly snapshot: StoredSnapshot; readonly written: Promise<unknown> } {
  const records: unknown[] = [];
  for (const [collection, rows] of Object.entries(collections)) {
    for (let start = 0; start < rows.length; start += ROWS_PER_RECORD) {
      const items = rows.slice(start, start + ROWS_PER_RECORD);
      records.push({ key: snapshotKey(records.length), ...rowsOfRecord(collection, items) });
    }
  }
  return {
    snapshot: { collections: Object.keys(collections), chunks: records.length },
    written: Promise.all(records.map(async (record) => store.put(record))),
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
): { readonly rows: Record<string, Record<string, unknown>[]>; readonly invalid: SyncRowError[] } {
  const rows: Record<string, Record<string, unknown>[]> = {};
  const invalid: SyncRowError[] = [];
  for (const name of collections) rows[name] = [];
  for (const record of records) {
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
  }
  return { rows, invalid };
}

/** Version 1 kept the whole first view in one record, with the rows that later changes replaced. */
export async function convertSnapshotRecord(
  transaction: IDBPTransaction<unknown, string[], "versionchange">,
): Promise<void> {
  const store = transaction.objectStore(META_STORE);
  const [old, state, changes] = await Promise.all([
    store.get(META_SNAPSHOT_KEY) as Promise<unknown>,
    store.get(META_STATE_KEY) as Promise<unknown>,
    transaction.objectStore(ROWS_STORE).getAllKeys(),
  ]);
  const replaced = new Set<unknown>(changes);
  const collections = isPlainRecord(old) ? old["collections"] : undefined;
  if (!isPlainRecord(collections) || !isPlainRecord(state)) return;
  const rows: Rows = {};
  for (const [name, items] of Object.entries(collections)) {
    // Left out, a collection that cannot be read makes the client ask for the whole snapshot.
    if (Array.isArray(items) && items.every(isPlainRecord))
      rows[name] = items.filter((item) => !replaced.has(rowKeyOf(name, item)));
  }
  const { snapshot, written } = writeSnapshot(store, rows);
  await Promise.all([written, store.delete(META_SNAPSHOT_KEY), store.put({ ...state, snapshot })]);
}
