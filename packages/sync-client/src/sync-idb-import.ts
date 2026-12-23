import type { IDBPDatabase } from "idb";
import { z } from "zod";

import { deleteWithFactory, openWithFactory, type SyncIdbFactory } from "./sync-idb-factory.ts";
import { META_STORE, OUTBOX_STORE, storedOutboxRecordSchema } from "./sync-idb-schema.ts";

const OWNER_KEY = "replica_owner";
const ownerSchema = z.object({ accountId: z.string().min(1) });

/** Replicas that an older client left for the same scope under other database names. */
export interface SyncSupersededReplicas {
  readonly dbNames: readonly string[];
  /** Account opening the replica. A database claimed by another Account is left for its cleanup. */
  readonly accountId?: string | undefined;
}

/**
 * Moves the queued changes of superseded replicas into `target`, then deletes those databases.
 * Their rows are not copied: they are a copy of Service state in an older shape, and a snapshot
 * replaces them. Queued changes exist nowhere else, so a database is deleted only after its changes
 * are committed to `target`, and an interrupted move can run again.
 */
export async function adoptSupersededOutboxes(
  factory: SyncIdbFactory,
  target: IDBPDatabase,
  { dbNames, accountId }: SyncSupersededReplicas,
): Promise<void> {
  const existing = await readDatabaseNames(factory);
  for (const dbName of dbNames) {
    if (dbName === target.name || (existing && !existing.has(dbName))) continue;
    const entries = await claimOutbox(factory, dbName, accountId);
    if (!entries) continue;
    const tx = target.transaction(OUTBOX_STORE, "readwrite");
    for (const entry of entries) {
      const parsed = storedOutboxRecordSchema.safeParse(entry);
      // Keep an entry a previous attempt already moved, which may since have been rejected.
      if (parsed.success && (await tx.store.getKey(parsed.data.key)) === undefined)
        await tx.store.add(parsed.data);
    }
    await tx.done;
    await deleteWithFactory(factory, dbName);
  }
}

async function readDatabaseNames(factory: SyncIdbFactory): Promise<Set<string> | undefined> {
  if (typeof factory.databases !== "function") return undefined;
  const databases = await factory.databases();
  return new Set(databases.flatMap(({ name }) => (name ? [name] : [])));
}

/** Claims and reads in one transaction, so two Accounts can never adopt the same changes. */
async function claimOutbox(
  factory: SyncIdbFactory,
  dbName: string,
  accountId: string | undefined,
): Promise<unknown[] | undefined> {
  const source = await openWithFactory(factory, dbName, () => undefined);
  try {
    const tx = source.transaction([META_STORE, OUTBOX_STORE], "readwrite");
    const meta = tx.objectStore(META_STORE);
    const claim: unknown = await meta.get(OWNER_KEY);
    const owner = ownerSchema.safeParse(claim);
    const isOurs = claim === undefined || (owner.success && owner.data.accountId === accountId);
    const entries = isOurs ? await tx.objectStore(OUTBOX_STORE).getAll() : undefined;
    if (isOurs && accountId) await meta.put({ key: OWNER_KEY, accountId });
    await tx.done;
    return entries;
  } finally {
    source.close();
  }
}
