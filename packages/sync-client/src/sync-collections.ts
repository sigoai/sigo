import type { Collection } from "@tanstack/db";
import { z } from "zod";

import type { SyncChangeRecord } from "./protocol.ts";
import type { SyncRowOptimisticOp } from "./sync-outbox.ts";
import type { SyncPatchCondition } from "./sync-patch.ts";
import type { SyncRowError } from "./sync-row-error.ts";

// Collection vocabulary for the Sync client: collection descriptors, the public typed facade,
// and the internal synced/optimistic row state each collection keeps.

export type SyncRowParse =
  | { readonly ok: true; readonly id: string; readonly item: Record<string, unknown> }
  | { readonly ok: false; readonly error: z.ZodError };

export interface SyncCollectionEntry {
  readonly name: string;
  /**
   * Names the page that a row belongs to. A session holds the rows of a collection with partitions
   * only while their partition is open, so nobody can ask such a collection for all of its rows.
   */
  readonly partitionOf?: ((item: Record<string, unknown>) => string) | undefined;
  readonly readKey?: ((item: Record<string, unknown>) => string | undefined) | undefined;
  readonly parseEntry: (raw: unknown) => SyncRowParse;
}

interface SyncTypedCollection<T extends Record<string, unknown>> extends SyncCollectionEntry {
  readonly schema: z.ZodType<T>;
  readonly getKey: (item: T) => string;
  readonly readTyped?: ((item: Record<string, unknown>) => T | undefined) | undefined;
  readonly rememberTyped?: ((item: T) => void) | undefined;
  readonly getCachedFacade?:
    | ((owner: object, create: () => SyncCollection<T>) => SyncCollection<T>)
    | undefined;
}

/** A collection that a session holds as a whole. `getCollection` reads it. */
export interface SyncCollectionDescriptor<
  T extends Record<string, unknown>,
> extends SyncTypedCollection<T> {
  readonly partitionOf?: undefined;
}

/** A collection that a session holds in parts. Only `getPartition` reads it. */
export interface SyncPartitionedCollectionDescriptor<
  T extends Record<string, unknown>,
> extends SyncTypedCollection<T> {
  readonly partitionOf: (item: Record<string, unknown>) => string;
}

export interface SyncCollectionConfig<T extends Record<string, unknown>> {
  readonly name: string;
  readonly schema: z.ZodType<T>;
  readonly getKey: (item: T) => string;
  /** Optional fast structural validator for hot 10k-row snapshot paths; falls back to `schema.safeParse`. */
  readonly fastParse?: ((raw: unknown) => T | undefined) | undefined;
}

/** Creates a typed, runtime-validated collection descriptor for `openSyncSession` and `getCollection`. */
export function defineSyncCollection<T extends Record<string, unknown>>(
  config: SyncCollectionConfig<T>,
): SyncCollectionDescriptor<T> {
  return describeCollection(config);
}

/**
 * The same for a collection whose rows each belong to one page. The Service must send it as deferred.
 * Its rows are stored on the device, and `getPartition` reads those of one page.
 */
export function definePartitionedSyncCollection<T extends Record<string, unknown>>(
  config: SyncCollectionConfig<T> & {
    /** Never changes for a row. */
    readonly partitionOf: (item: T) => string;
  },
): SyncPartitionedCollectionDescriptor<T> {
  const described = describeCollection(config);
  return {
    ...described,
    partitionOf: (row) =>
      config.partitionOf(described.readTyped?.(row) ?? config.schema.parse(row)),
  };
}

function describeCollection<T extends Record<string, unknown>>(
  config: SyncCollectionConfig<T>,
): SyncCollectionDescriptor<T> {
  const { fastParse } = config;
  const validatedItems = new WeakMap<Record<string, unknown>, T>();
  const facadesByOwner = new WeakMap<object, SyncCollection<T>>();
  return {
    name: config.name,
    schema: config.schema,
    getKey: config.getKey,
    readKey: (item) => {
      const known = validatedItems.get(item);
      return known !== undefined ? config.getKey(known) : undefined;
    },
    readTyped: (item) => validatedItems.get(item),
    rememberTyped: (item) => {
      validatedItems.set(item, item);
    },
    getCachedFacade: (owner, create) => {
      const existing = facadesByOwner.get(owner);
      if (existing) return existing;
      const next = create();
      facadesByOwner.set(owner, next);
      return next;
    },
    parseEntry: (raw: unknown) => {
      if (fastParse) {
        const fast = fastParse(raw);
        if (fast !== undefined) {
          validatedItems.set(fast, fast);
          return { ok: true, id: config.getKey(fast), item: fast };
        }
      }
      const parsed = config.schema.safeParse(raw);
      if (!parsed.success) return { ok: false, error: parsed.error };
      validatedItems.set(parsed.data, parsed.data);
      return { ok: true, id: config.getKey(parsed.data), item: parsed.data };
    },
  };
}

export interface SyncCollection<T extends Record<string, unknown>> {
  readonly name: string;
  get(id: string): T | undefined;
  has(id: string): boolean;
  /** The row as the Service has it, without what this device changed and has not sent yet. */
  getConfirmed(id: string): T | undefined;
  list(): readonly T[];
  getState(): readonly T[];
  getInitialState(): readonly T[];
  readonly size: number;
  subscribe(listener: () => void): () => void;
  applyOptimisticUpsert(mutationId: string, item: T): void;
  applyOptimisticPatch(
    mutationId: string,
    id: string,
    patch: Partial<T>,
    when?: readonly SyncPatchCondition[],
  ): void;
  applyOptimisticDelete(mutationId: string, id: string): void;
  clearOptimistic(mutationId: string): void;
}

export interface SyncWriter<T extends Record<string, unknown>> {
  begin: (options?: { snapshot?: boolean }) => void;
  write: (
    message:
      | { type: "insert"; value: T }
      | { type: "update"; value: T }
      | { type: "delete"; key: string },
  ) => void;
  commit: () => void;
  markReady: () => void;
}

export type InternalOptimisticOp = SyncRowOptimisticOp & { readonly id: string };

/**
 * Ends a read of stored rows. Rows that changed since it began stay as they are, and with `isComplete`
 * the rows that the store no longer has go. Returns the first invalid row.
 */
export type FinishPartitionRead = (
  items: readonly unknown[],
  isComplete: boolean,
) => SyncRowError | undefined;

export interface SyncParsedRow {
  readonly id: string;
  readonly item: Record<string, unknown>;
}

export interface InternalCollectionState {
  readonly entry: SyncCollectionEntry;
  readonly tanstack: Collection<Record<string, unknown>, string>;
  readonly syncedRows: Map<string, Record<string, unknown>>;
  readonly effectiveRows: Map<string, Record<string, unknown>>;
  readonly renderedKeys: Set<string>;
  readonly optimisticOrder: string[];
  readonly optimisticByMutation: Map<string, InternalOptimisticOp[]>;
  readonly listeners: Set<() => void>;
  writer: SyncWriter<Record<string, unknown>> | null;
  getCachedList(): readonly Record<string, unknown>[];
  isReady(): boolean;
  recomputeKeys(ids: Iterable<string>): void;
  /** Loads every valid cached row and returns the first invalid one, if any. */
  replaceAllSynced(items: readonly Record<string, unknown>[]): SyncRowError | undefined;
  /** Applies rows in order, returns them all, and throws `SyncRowError` at the first invalid one. */
  upsertSyncedBatch(items: readonly unknown[]): readonly SyncParsedRow[];
  /** Starts reading the stored rows of a partition. A later read of it, or closing it, ends this one. */
  beginPartitionRead(partition: string): FinishPartitionRead;
  dropPartition(partition: string): void;
  pruneSyncedExcept(keepIds: ReadonlySet<string>): void;
  /** Throws `SyncRowError` and leaves the current row in place when the payload is invalid. */
  applySyncedChange(change: SyncChangeRecord): void;
  applyOptimistic(mutationId: string, op: SyncRowOptimisticOp): void;
  clearOptimistic(mutationId: string): void;
  clearAll(): void;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function stripVirtualProps(item: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item)) {
    if (
      key === "$collectionId" ||
      key === "$hasPendingWrites" ||
      key === "$key" ||
      key === "$origin"
    ) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}
