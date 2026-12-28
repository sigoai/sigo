import type { SyncChangeRecord } from "./protocol.ts";
import type { SyncCollection } from "./sync-client-types.ts";
import { createTypedFacade } from "./sync-collection-facade.ts";
import {
  isPlainRecord,
  type InternalCollectionState,
  type SyncPartitionedCollectionDescriptor,
} from "./sync-collections.ts";
import { createMemoryPartitions, type SyncPartitionStorage } from "./sync-partition-storage.ts";
import { SyncRowError } from "./sync-row-error.ts";
import { scheduleRemoval } from "./sync-session-removal.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";

// Collections with partitions (ADR-0112). Every row of them is synced and stored on this device, and a
// session holds only the partitions that are open, because all of them together slow down every page.
// The store has the rows of the others: a change that arrives for one goes there without loading it.

/**
 * How long a closed partition stays. Going back and forth between pages does not read it again, and the
 * rows of the first page wait here until the page has opened them.
 */
const CLOSED_FOR_MS = 30_000;

/** A partition that is open, or was a moment ago. */
export interface HeldPartition {
  readonly listeners: Set<() => void>;
  isLoaded: boolean;
  dropTimer: ReturnType<typeof setTimeout> | null;
}

/** The rows of the collections with partitions that belong to one page. */
export interface SyncPartition {
  /** Its rows in one collection. While the partition is closed there may be none, or old ones. */
  getCollection<T extends Record<string, unknown>>(
    descriptor: SyncPartitionedCollectionDescriptor<T>,
  ): SyncCollection<T>;
  /**
   * Whether no row is missing. Not while the partition is closed or being read, nor before the Service
   * has sent everything once.
   */
  isLoaded(): boolean;
  /**
   * Reads the rows from this device and keeps them live until the returned function is called.
   * `listener` hears when the rows or `isLoaded` may have changed.
   */
  open(listener?: () => void): () => void;
}

function partitioned(runtime: SyncSessionRuntime): readonly InternalCollectionState[] {
  return [...runtime.collectionsByName.values()].filter(({ entry }) => entry.partitionOf);
}

export function partitionedNames(runtime: SyncSessionRuntime): readonly string[] {
  return partitioned(runtime).map(({ entry }) => entry.name);
}

function partitionOf(runtime: SyncSessionRuntime, name: string, item: unknown): string | null {
  const entry = runtime.collectionsByName.get(name)?.entry;
  if (!entry?.partitionOf || !isPlainRecord(item)) return null;
  const parsed = entry.parseEntry(item);
  return parsed.ok ? entry.partitionOf(parsed.item) : null;
}

function keepInMemory(runtime: SyncSessionRuntime): SyncPartitionStorage {
  return (runtime.memoryPartitions ??= createMemoryPartitions((name, item) =>
    partitionOf(runtime, name, item),
  ));
}

/** Asks the Service for every row again, on a new connection if one is open. */
function requestSnapshot(runtime: SyncSessionRuntime): void {
  runtime.needsCollectionSnapshot = true;
  const socket = runtime.activeSocket;
  if (!socket) return;
  // What the old connection still delivers must not count as the new snapshot, and a connection that
  // was only being made must not keep the next one waiting.
  runtime.activeSocket = null;
  runtime.activeRpcClient = null;
  runtime.networkLoss.abort();
  runtime.networkLoss = new AbortController();
  runtime.connecting = false;
  socket.close(1000, "replica_incomplete");
  // Its close event can take minutes.
  runtime.setStatus("disconnected");
  runtime.scheduleReconnect();
}

/**
 * Runs a task on the stored partitions, after the writes before it. A device that cannot store or read
 * them any more keeps them in memory from then on, and loads them from the Service.
 */
function withStore(
  runtime: SyncSessionRuntime,
  task: (store: SyncPartitionStorage) => Promise<void>,
): Promise<void> {
  return runtime.enqueueStorageWrite(async () => {
    const store = runtime.memoryPartitions ?? runtime.storage?.partitions ?? keepInMemory(runtime);
    try {
      await task(store);
    } catch (error) {
      if (runtime.closed || runtime.revoked) return;
      if (error instanceof SyncRowError) runtime.reportProtocolError(error, "replica");
      // Memory cannot fail: this is the storage that failed before.
      else if (runtime.memoryPartitions) return;
      else keepInMemory(runtime);
      requestSnapshot(runtime);
    }
  });
}

/** Stores a change, also one of a partition that is closed. */
export function storeDelta(
  runtime: SyncSessionRuntime,
  seq: number,
  change: SyncChangeRecord,
  onStored?: () => void,
): Promise<void> {
  const { storage } = runtime;
  const partition =
    change.op === "delete" ? null : partitionOf(runtime, change.collection, change.payload);
  const save = async () => {
    await storage?.saveDelta({ seq, change, partition });
    onStored?.();
    scheduleRemoval(runtime);
  };
  if (!runtime.collectionsByName.get(change.collection)?.entry.partitionOf)
    return storage ? runtime.enqueueStorageWrite(save) : Promise.resolve();
  return withStore(runtime, async () => {
    runtime.memoryPartitions?.applyChange(change);
    await save();
  });
}

/** Stores the first view of a snapshot. The rows of all partitions make way for its chunks. */
export function storeSnapshot(
  runtime: SyncSessionRuntime,
  collections: Readonly<Record<string, readonly Record<string, unknown>[]>>,
  onStored: () => void,
): void {
  const { storage, role, snapshotSeq: seq, snapshotKey: scopeKey } = runtime;
  const save = async () => {
    runtime.memoryPartitions?.clear();
    await storage?.saveSnapshot({ seq, scopeKey, role, collections });
    onStored();
  };
  if (partitioned(runtime).length > 0) void withStore(runtime, save);
  else void runtime.enqueueStorageWrite(save);
}

/** Stores a chunk of a snapshot and keeps only the rows of partitions that are held. */
export function storeChunk(
  runtime: SyncSessionRuntime,
  col: InternalCollectionState,
  items: readonly unknown[],
): void {
  const partitions = new Set<string>();
  for (const { item } of col.upsertSyncedBatch(items)) {
    const partition = col.entry.partitionOf?.(item);
    if (partition !== undefined) partitions.add(partition);
  }
  const chunk = { collection: col.entry.name, items, partitions: [...partitions] };
  void withStore(runtime, (store) => store.saveChunk(chunk));
}

/** Every chunk of a snapshot has been handed to the store. */
export function finishPartitions(runtime: SyncSessionRuntime, onStored: () => void): void {
  void withStore(runtime, async (store) => {
    await store.finish(partitionedNames(runtime));
    onStored();
  });
  reloadPartitions(runtime);
}

/** Reads what is stored of a partition into memory. */
function readPartition(
  runtime: SyncSessionRuntime,
  partition: string,
  held: HeldPartition,
): Promise<void> {
  const reads = new Map(
    partitioned(runtime).map((col) => [col.entry.name, col.beginPartitionRead(partition)]),
  );
  return withStore(runtime, async (store) => {
    if (runtime.closed || runtime.partitions.get(partition) !== held) return;
    const { rows, isComplete } = await store.readPartition(partition, [...reads.keys()]);
    if (runtime.partitions.get(partition) !== held) return;
    let invalid: SyncRowError | undefined;
    runtime.batchCollectionChanges(() => {
      for (const { collection, items } of rows) {
        const problem = reads.get(collection)?.(items, isComplete);
        invalid ??= problem;
      }
      if (!isComplete || invalid || held.isLoaded) return;
      held.isLoaded = true;
      runtime.notifyCollection(() => {
        for (const listener of held.listeners) listener();
      });
    });
    if (invalid) throw invalid;
  });
}

/** Reads every held partition again, because another snapshot is stored. */
export function reloadPartitions(runtime: SyncSessionRuntime): void {
  for (const [partition, held] of runtime.partitions) void readPartition(runtime, partition, held);
}

/** Takes the rows of a storage that keeps them with all others, because it has no partitions. */
export function adoptPartitions(
  runtime: SyncSessionRuntime,
  stored: Readonly<Record<string, readonly unknown[]>>,
): void {
  if (runtime.storage?.partitions || !partitionedNames(runtime).some((name) => stored[name]))
    return;
  void withStore(runtime, async (store) => {
    for (const collection of partitionedNames(runtime))
      await store.saveChunk({ collection, items: stored[collection] ?? [], partitions: [] });
    await store.finish(partitionedNames(runtime));
  });
}

/** Holds a partition for a page that is about to open it. Resolves once what is stored was read. */
export function holdPartition(runtime: SyncSessionRuntime, partition: string): Promise<void> {
  return hold(runtime, partition).reading;
}

function hold(runtime: SyncSessionRuntime, partition: string) {
  const existing = runtime.partitions.get(partition);
  if (existing) return { held: existing, reading: Promise.resolve() };
  const held: HeldPartition = { listeners: new Set(), isLoaded: false, dropTimer: null };
  runtime.partitions.set(partition, held);
  scheduleDrop(runtime, partition, held);
  return { held, reading: readPartition(runtime, partition, held) };
}

function scheduleDrop(runtime: SyncSessionRuntime, partition: string, held: HeldPartition): void {
  if (held.dropTimer !== null) clearTimeout(held.dropTimer);
  if (runtime.closed) return;
  held.dropTimer = setTimeout(() => {
    held.dropTimer = null;
    if (held.listeners.size > 0) return;
    runtime.partitions.delete(partition);
    runtime.batchCollectionChanges(() => {
      for (const col of partitioned(runtime)) col.dropPartition(partition);
    });
  }, CLOSED_FOR_MS);
}

/** Ends every timer of a session that closes. */
export function releasePartitions(runtime: SyncSessionRuntime): void {
  for (const { dropTimer } of runtime.partitions.values())
    if (dropTimer !== null) clearTimeout(dropTimer);
  runtime.partitions.clear();
}

export function getPartition(runtime: SyncSessionRuntime, partition: string): SyncPartition {
  return {
    getCollection(descriptor) {
      const col = runtime.collectionsByName.get(descriptor.name);
      if (!col?.entry.partitionOf)
        throw new Error(`This session has no partitioned collection "${descriptor.name}".`);
      return createTypedFacade(
        col,
        descriptor,
        (error) => runtime.reportProtocolError(error, "replica"),
        partition,
      );
    },
    isLoaded: () => runtime.partitions.get(partition)?.isLoaded ?? false,
    open(listener = () => undefined) {
      // Its own function, so that the same listener can open a partition twice.
      const heard = () => listener();
      const { held } = hold(runtime, partition);
      held.listeners.add(heard);
      const stops = partitioned(runtime).map(({ listeners }) => {
        listeners.add(heard);
        return () => listeners.delete(heard);
      });
      return () => {
        for (const stop of stops) stop();
        if (!held.listeners.delete(heard) || held.listeners.size > 0) return;
        if (runtime.partitions.get(partition) === held) scheduleDrop(runtime, partition, held);
      };
    },
  };
}

/** The partition of a row, also of one that this session does not hold. */
export async function findPartition<T extends Record<string, unknown>>(
  runtime: SyncSessionRuntime,
  descriptor: SyncPartitionedCollectionDescriptor<T>,
  id: string,
): Promise<string | undefined> {
  await runtime.localReady;
  const held = runtime.collectionsByName.get(descriptor.name)?.effectiveRows.get(id);
  if (held) return descriptor.partitionOf(held);
  let row: unknown;
  await withStore(runtime, async (store) => {
    row = await store.readRow(descriptor.name, id);
  });
  return partitionOf(runtime, descriptor.name, row) ?? undefined;
}
