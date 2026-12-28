import type { IDBPDatabase } from "idb";

import {
  BY_ROW_INDEX,
  BY_WAITING_INDEX,
  META_STORE,
  ROWS_STORE,
  isPlainRecord,
  rowKeyOf,
  rowsOfRecord,
} from "./sync-idb-schema.ts";
import { writeReplica } from "./sync-idb-writer.ts";

// A change is stored beside the snapshot and hides the row it replaces. The replaced row is still text
// on this device, which a person who deleted or edited it expects to be gone, so it is taken out of its
// snapshot record soon after. Changes that arrive together share one rewrite of each record. A change
// is marked as `waiting` until then, so what an app that stopped did not finish is found again.

/** Takes every row that a stored change replaces out of the snapshot. */
export function removeSupersededRows(db: IDBPDatabase): Promise<void> {
  return writeReplica(db, async (tx) => {
    const records = tx.objectStore(META_STORE);
    const changes = tx.objectStore(ROWS_STORE);
    const waiting = await changes.index(BY_WAITING_INDEX).getAllKeys();
    const holders = await Promise.all(waiting.map((pk) => records.index(BY_ROW_INDEX).getKey(pk)));
    const replaced = new Set<unknown>(waiting);
    await Promise.all([
      ...[...new Set(holders)].map(async (key) => {
        if (key === undefined) return;
        const record: unknown = await records.get(key);
        if (!isPlainRecord(record) || !Array.isArray(record["items"])) return;
        const collection = String(record["collection"]);
        const items: unknown[] = record["items"];
        const left = items.filter((item) => !replaced.has(rowKeyOf(collection, item)));
        await records.put({ ...record, ...rowsOfRecord(collection, left) });
      }),
      ...waiting.map(async (pk) => {
        const change: unknown = await changes.get(pk);
        if (!isPlainRecord(change)) return;
        const { waiting: _waiting, ...done } = change;
        await changes.put(done);
      }),
    ]);
  });
}
