import type { SyncChangeRecord } from "./protocol.ts";
import { isPlainRecord, type SyncCollectionEntry } from "./sync-collections.ts";
import type { SyncDeferredRows } from "./sync-idb-deferred.ts";
import { scheduleRemoval } from "./sync-session-removal.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";

// Deferred collections load in the background, and a page that opens on some of their rows cannot wait
// for all of them. A partition is the rows one page shows: they can be read first.

function partitionOf(runtime: SyncSessionRuntime, collection: string, row: unknown): string | null {
  const state = runtime.collectionsByName.get(collection);
  if (!state?.entry.partitionOf || !isPlainRecord(row)) return null;
  const read = (name: string, id: string) =>
    runtime.collectionsByName.get(name)?.syncedRows.get(id);
  return state.entry.partitionOf(row, read) ?? null;
}

/** Partitions of rows that belong together in one stored record. Null stands for one that is not known. */
export function partitionsOf(
  runtime: SyncSessionRuntime,
  collection: string,
  rows: readonly unknown[],
): readonly (string | null)[] {
  return [...new Set(rows.map((row) => partitionOf(runtime, collection, row)))];
}

export function storeDelta(
  runtime: SyncSessionRuntime,
  seq: number,
  change: SyncChangeRecord,
  onStored?: () => void,
): Promise<void> {
  const { storage } = runtime;
  if (!storage) return Promise.resolve();
  const partitions = partitionsOf(runtime, change.collection, [change.payload]);
  return runtime.enqueueStorageWrite(async () => {
    await storage.saveDelta({ seq, change, partitions });
    onStored?.();
    scheduleRemoval(runtime);
  });
}

/** The session holds every row: from this device, or because the Service has sent all of them. */
export function setComplete(runtime: SyncSessionRuntime): void {
  runtime.complete = true;
  for (const resolve of runtime.completeWaiters) resolve();
  runtime.completeWaiters.clear();
}

/** Rows of deferred collections that one page shows. */
export interface SyncPartition {
  readonly partition: string;
  readonly collections: readonly SyncCollectionEntry[];
}

/**
 * Reads the rows of a partition that are stored on this device, before the others. False when they are not
 * stored, or the Service replaces them right now.
 */
export async function readStoredPartition(
  runtime: SyncSessionRuntime,
  { partition, collections }: SyncPartition,
): Promise<boolean> {
  const { storage, deferredReloads: reloads } = runtime;
  const names = collections.map(({ name }) => name);
  if (!storage?.deferred || !names.every((name) => reloads.has(name))) return false;
  const reading = storage.deferred.readPartition(partition, names);
  runtime.urgentRead = reading.catch(() => undefined);
  return addPartition(runtime, partition, await reading);
}

/** Adds rows that `readPartition` gave to the load of stored rows that is under way. */
export function addPartition(
  runtime: SyncSessionRuntime,
  partition: string,
  parts: readonly SyncDeferredRows[],
): boolean {
  if (runtime.snapshotBuffer && runtime.snapshotDeferred.length > 0) return false;
  let valid = true;
  runtime.batchCollectionChanges(() => {
    for (const { collection, items } of parts)
      if (runtime.deferredReloads.get(collection)?.add(items)) valid = false;
  });
  if (valid) runtime.knownPartitions.add(partition);
  return valid;
}

export async function loadPartition(
  runtime: SyncSessionRuntime,
  wanted: SyncPartition,
): Promise<void> {
  await runtime.localReady;
  if (runtime.complete || runtime.knownPartitions.has(wanted.partition)) return;
  try {
    if (await readStoredPartition(runtime, wanted)) return;
  } catch {
    // The background load reads the same records and reports what is wrong with them.
  }
  if (runtime.complete) return;
  await new Promise<void>((resolve) => {
    runtime.completeWaiters.add(resolve);
  });
}
