import type { IDBPDatabase } from "idb";

import { META_STORE, ROWS_STORE, isPlainRecord, rowPrimaryKey } from "./sync-idb-schema.ts";
import { readRowId } from "./sync-row-error.ts";

// A change is stored beside the snapshot and hides the row it replaces. The replaced row is still text
// on this device, which a person who deleted or edited it expects to be gone, so it is taken out of its
// snapshot record soon after. Changes that arrive together share one rewrite of each record, and a row
// is in a record once, so later changes of it cost nothing.

export interface SupersededRows {
  /** Forgets everything: another snapshot is stored or read. */
  reset(): void;
  /** Some snapshot records were not read in this session yet, so their rows cannot be found. */
  expectMore(): void;
  /** Every snapshot record was seen. */
  complete(): void;
  /** A snapshot record holds these rows. */
  locate(key: string, collection: string, items: readonly unknown[]): void;
  /** The same for the rows of a first view, without doing the work before the first paint. */
  locateLater(key: string, collection: string, items: readonly unknown[]): void;
  /** A stored change replaces this row. */
  add(pk: string): void;
  /** Takes the replaced rows out of their records. */
  remove(): Promise<void>;
}

export function createSupersededRows(getDb: () => Promise<IDBPDatabase>): SupersededRows {
  const recordOf = new Map<string, string>();
  const waiting = new Set<string>();
  /** Records whose rows are not in `recordOf` yet. */
  let unsorted: Parameters<SupersededRows["locate"]>[] = [];
  let isComplete = true;

  function locate(key: string, collection: string, items: readonly unknown[]): void {
    for (const item of items) {
      const id = readRowId(item);
      if (id !== null) recordOf.set(rowPrimaryKey(collection, id), key);
    }
  }

  function sort(): void {
    for (const record of unsorted) locate(...record);
    unsorted = [];
  }

  function takeByRecord(): Map<string, string[]> {
    sort();
    const byRecord = new Map<string, string[]>();
    for (const pk of waiting) {
      const key = recordOf.get(pk);
      if (key === undefined) {
        // It is new since the snapshot.
        if (isComplete) waiting.delete(pk);
        continue;
      }
      const pks = byRecord.get(key);
      if (pks) pks.push(pk);
      else byRecord.set(key, [pk]);
    }
    return byRecord;
  }

  return {
    reset() {
      recordOf.clear();
      waiting.clear();
      unsorted = [];
      isComplete = true;
    },
    expectMore() {
      isComplete = false;
    },
    complete() {
      isComplete = true;
      sort();
    },
    locate,
    locateLater(...record) {
      unsorted.push(record);
    },
    add(pk) {
      if (!isComplete || unsorted.length > 0 || recordOf.has(pk)) waiting.add(pk);
    },
    async remove() {
      const byRecord = takeByRecord();
      if (byRecord.size === 0) return;
      const tx = (await getDb()).transaction([META_STORE, ROWS_STORE], "readwrite");
      const records = tx.objectStore(META_STORE);
      const changes = tx.objectStore(ROWS_STORE);
      await Promise.all(
        [...byRecord].map(async ([key, pks]) => {
          const [record, ...stored]: unknown[] = await Promise.all([
            records.get(key),
            ...pks.map((pk) => changes.getKey(pk)),
          ]);
          if (!isPlainRecord(record) || !Array.isArray(record["items"])) return;
          const { collection, items } = record;
          // Another tab may have stored a new snapshot, which has this row and no change of it.
          const replaced = new Set(stored);
          await records.put({
            ...record,
            items: items.filter(
              (item) => !replaced.has(rowPrimaryKey(String(collection), readRowId(item) ?? "")),
            ),
          });
        }),
      );
      await tx.done;
      for (const pk of [...byRecord.values()].flat()) {
        waiting.delete(pk);
        recordOf.delete(pk);
      }
    },
  };
}
