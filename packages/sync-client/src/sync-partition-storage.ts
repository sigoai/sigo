import type { SyncChangeRecord } from "./protocol.ts";
import { rowKeyOf, rowPrimaryKey } from "./sync-idb-schema.ts";
import { readRowId } from "./sync-row-error.ts";

// Where the rows of partitioned collections are kept (ADR-0112). A session holds only the partitions
// that are open, so everything else about them goes through this port.

/** Some rows of one collection. */
export interface SyncPartitionRows {
  readonly collection: string;
  readonly items: readonly unknown[];
}

export interface SyncStoredPartition {
  /** Rows of other partitions may come with them. */
  readonly rows: readonly SyncPartitionRows[];
  /** False until every chunk of the snapshot is stored. */
  readonly isComplete: boolean;
}

export interface SyncPartitionStorage {
  readPartition(partition: string, collections: readonly string[]): Promise<SyncStoredPartition>;
  /** Finds one row, whatever partition it belongs to. */
  readRow(collection: string, id: string): Promise<unknown>;
  /** Keeps one chunk of a snapshot. `partitions` are those that its rows belong to. */
  saveChunk(input: SyncPartitionRows & { readonly partitions: readonly string[] }): Promise<void>;
  /** States that every chunk of these collections is stored. */
  finish(collections: readonly string[]): Promise<void>;
}

export interface SyncMemoryPartitions extends SyncPartitionStorage {
  /** Another snapshot begins. */
  clear(): void;
  applyChange(change: SyncChangeRecord): void;
}

/** Keeps the rows for as long as the session lasts, on a device that has no storage or lost it. */
export function createMemoryPartitions(
  partitionOf: (collection: string, item: unknown) => string | null,
): SyncMemoryPartitions {
  const rows = new Map<string, { readonly partition: string | null; readonly item: unknown }>();
  let isComplete = false;

  const keep = (collection: string, item: unknown) =>
    rows.set(rowKeyOf(collection, item), { partition: partitionOf(collection, item), item });

  return {
    clear() {
      rows.clear();
      isComplete = false;
    },
    applyChange({ op, collection, entityId, payload }) {
      if (op === "delete") rows.delete(rowPrimaryKey(collection, entityId));
      else keep(collection, payload);
    },
    async readPartition(partition, collections) {
      const found = new Map(collections.map((collection) => [collection, [] as unknown[]]));
      for (const [key, row] of rows) {
        if (row.partition === partition) found.get(key.slice(0, key.indexOf("\0")))?.push(row.item);
      }
      return {
        rows: [...found].map(([collection, items]) => ({ collection, items })),
        isComplete,
      };
    },
    readRow: async (collection, id) => rows.get(rowPrimaryKey(collection, id))?.item,
    async saveChunk({ collection, items }) {
      for (const item of items) if (readRowId(item) !== null) keep(collection, item);
    },
    async finish() {
      isComplete = true;
    },
  };
}
