import type { IDBPDatabase } from "idb";
import { z } from "zod";

import { openWithFactory, type SyncIdbFactory } from "./sync-idb-factory.ts";
import {
  META_STATE_KEY,
  META_SNAPSHOT_KEY,
  META_STORE,
  OUTBOX_STORE,
  ROWS_STORE,
} from "./sync-idb-schema.ts";

const MIGRATION_KEY = "legacy_import";
const OWNER_KEY = "replica_owner";
const STORES = [META_STORE, ROWS_STORE, OUTBOX_STORE] as const;
const ownerSchema = z.object({ accountId: z.string().min(1) });

export interface SyncLegacyReplica {
  readonly dbName: string;
  readonly accountId: string;
}

/**
 * Assigns an unscoped replica to the Account whose existing signed-in session opened it.
 * Callers must erase the unscoped replica on sign-out/account switch.
 * Source rows remain intact until erasure so an interrupted import can be retried.
 */
export async function importLegacyReplica(
  factory: SyncIdbFactory,
  target: IDBPDatabase,
  legacy: SyncLegacyReplica,
): Promise<void> {
  if (target.name === legacy.dbName || (await target.get(META_STORE, MIGRATION_KEY))) return;
  const source = await openWithFactory(factory, legacy.dbName, () => undefined);
  try {
    // Claim and read in one transaction to serialize overlapping upgrades across Accounts and tabs.
    const sourceTx = source.transaction(STORES, "readwrite");
    const meta = sourceTx.objectStore(META_STORE);
    const claim: unknown = await meta.get(OWNER_KEY);
    const owner = ownerSchema.safeParse(claim);
    if (claim !== undefined && (!owner.success || owner.data.accountId !== legacy.accountId)) {
      await sourceTx.done;
      return;
    }
    const state: unknown = await meta.get(META_STATE_KEY);
    const snapshot: unknown = await meta.get(META_SNAPSHOT_KEY);
    const rows = await sourceTx.objectStore(ROWS_STORE).getAll();
    const outbox = await sourceTx.objectStore(OUTBOX_STORE).getAll();
    if (state !== undefined || snapshot !== undefined || rows.length || outbox.length) {
      await meta.put({ key: OWNER_KEY, accountId: legacy.accountId });
    }
    await sourceTx.done;

    const targetTx = target.transaction(STORES, "readwrite");
    const targetMeta = targetTx.objectStore(META_STORE);
    if (!(await targetMeta.get(MIGRATION_KEY))) {
      if (state !== undefined) await targetMeta.put(state);
      if (snapshot !== undefined) await targetMeta.put(snapshot);
      await Promise.all(rows.map((row) => targetTx.objectStore(ROWS_STORE).put(row)));
      await Promise.all(outbox.map((entry) => targetTx.objectStore(OUTBOX_STORE).put(entry)));
      await targetMeta.put({ key: MIGRATION_KEY });
    }
    await targetTx.done;
  } finally {
    source.close();
  }
}
