import {
  DefaultRetryPolicy,
  NonRetriableError,
  OutboxManager,
  type OfflineTransaction,
} from "@tanstack/offline-transactions";
import { z } from "zod";

import type { SyncMutateInput } from "./protocol.ts";
import type { SyncOutboxStorageAdapter } from "./sync-idb.ts";
import { syncPatchConditionSchema, type SyncPatchCondition } from "./sync-patch.ts";

// Persistent FIFO mutation outbox built on `@tanstack/offline-transactions` (`OutboxManager`,
// `DefaultRetryPolicy`, `NonRetriableError`) backed by IndexedDB storage (ADR-0059, SIGO-650).

export type SyncOptimisticOp =
  | {
      readonly collection: string;
      readonly op: "upsert";
      readonly item: Record<string, unknown>;
    }
  | {
      readonly collection: string;
      readonly op: "delete";
      readonly id: string;
    }
  | {
      readonly collection: string;
      readonly op: "patch";
      readonly id: string;
      readonly patch: Record<string, unknown>;
      readonly when?: readonly SyncPatchCondition[] | undefined;
    };

export const syncOptimisticOpSchema: z.ZodType<SyncOptimisticOp> = z.discriminatedUnion("op", [
  z.object({
    collection: z.string().min(1),
    op: z.literal("upsert"),
    item: z.record(z.string(), z.unknown()),
  }),
  z.object({
    collection: z.string().min(1),
    op: z.literal("delete"),
    id: z.string().min(1),
  }),
  z.object({
    collection: z.string().min(1),
    op: z.literal("patch"),
    id: z.string().min(1),
    patch: z.record(z.string(), z.unknown()),
    when: z.array(syncPatchConditionSchema).optional(),
  }),
]);

export { syncPatchConditionSchema, type SyncPatchCondition };

export interface SyncClientMutateInput extends SyncMutateInput {
  readonly optimistic?: readonly SyncOptimisticOp[] | undefined;
}

export const syncMutationRejectionSchema: z.ZodObject<{
  mutationId: z.ZodString;
  type: z.ZodString;
  payload: z.ZodUnknown;
  code: z.ZodString;
  reason: z.ZodString;
  data: z.ZodOptional<z.ZodUnknown>;
}> = z.object({
  mutationId: z.string().min(1),
  type: z.string().min(1),
  payload: z.unknown(),
  code: z.string().min(1),
  reason: z.string(),
  data: z.unknown().optional(),
});

export type SyncMutationRejection<Code extends string = string> = Omit<
  z.infer<typeof syncMutationRejectionSchema>,
  "code"
> & { readonly code: Code };

/** Typed error thrown when `the sync service` permanently rejects a mutation (e.g. deleted entity or Guest role). */
export class SyncMutationRejectedError<Code extends string = string> extends NonRetriableError {
  readonly rejection: SyncMutationRejection<Code>;
  readonly code: Code;
  readonly mutationId: string;
  readonly reason: string;
  readonly data?: unknown;

  constructor(rejection: SyncMutationRejection<Code>) {
    super(rejection.reason || rejection.code);
    this.name = "SyncMutationRejectedError";
    this.rejection = rejection;
    this.code = rejection.code;
    this.mutationId = rejection.mutationId;
    this.reason = rejection.reason;
    if (rejection.data !== undefined) {
      this.data = rejection.data;
    }
  }
}

const codedErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string().optional(),
  data: z.unknown().optional(),
});

/** Returns permanent failures that should roll back locally and be removed from the outbox. */
export function classifySyncMutationRejection<Code extends string>(
  codes: ReadonlySet<Code> | undefined,
  error: unknown,
  input: SyncMutateInput,
): SyncMutationRejection<Code> | null {
  const candidate = error instanceof SyncMutationRejectedError ? error.rejection : error;
  const parsed = codedErrorSchema.safeParse(candidate);
  if (!parsed.success) return null;
  const { code, data, message } = parsed.data;
  if (!isRejectionCode(codes, code)) return null;
  if (error instanceof SyncMutationRejectedError) return { ...error.rejection, code };
  return { ...input, code, reason: message || code, ...(data !== undefined && { data }) };
}

function isRejectionCode<Code extends string>(
  codes: ReadonlySet<Code> | undefined,
  code: string,
): code is Code {
  const available: ReadonlySet<string> | undefined = codes;
  return available?.has(code) ?? false;
}

const outboxMetadataSchema = z.object({
  enqueueSeq: z.number().int().min(0),
  mutationId: z.string().min(1),
  type: z.string().min(1),
  payload: z.unknown(),
  optimistic: z.array(syncOptimisticOpSchema),
});

export interface PersistedOutboxEntry {
  readonly mutationId: string;
  readonly type: string;
  readonly payload: unknown;
  readonly optimistic: readonly SyncOptimisticOp[];
  readonly enqueueSeq: number;
  readonly createdAtMs: number;
  readonly retryCount: number;
  readonly nextAttemptAt: number;
}

export interface SyncOutboxStore {
  enqueue(input: SyncClientMutateInput): Promise<PersistedOutboxEntry>;
  list(): Promise<PersistedOutboxEntry[]>;
  remove(mutationId: string): Promise<void>;
  recordRetry(mutationId: string, error: Error): Promise<number>;
  resetRetryDelays(): Promise<void>;
  clear(): Promise<void>;
  count(): Promise<number>;
}

/** Creates an in-memory `SyncOutboxStorageAdapter` for environments without IndexedDB. */
export function createMemoryOutboxStorage(): SyncOutboxStorageAdapter {
  const entries = new Map<string, string>();
  return {
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => {
      entries.set(key, value);
    },
    delete: async (key) => {
      entries.delete(key);
    },
    keys: async () => [...entries.keys()],
    clear: async () => {
      entries.clear();
    },
  };
}

function toPersistedOutboxEntry(tx: OfflineTransaction): PersistedOutboxEntry | null {
  const parsed = outboxMetadataSchema.safeParse(tx.metadata);
  if (!parsed.success) return null;
  return {
    mutationId: parsed.data.mutationId,
    type: parsed.data.type,
    payload: parsed.data.payload,
    optimistic: parsed.data.optimistic,
    enqueueSeq: parsed.data.enqueueSeq,
    createdAtMs: tx.createdAt.getTime(),
    retryCount: tx.retryCount,
    nextAttemptAt: tx.nextAttemptAt,
  };
}

/**
 * Wraps `@tanstack/offline-transactions`'s `OutboxManager` and `DefaultRetryPolicy`
 * to store strictly ordered per-scope mutations with Zod validation on reads.
 */
export function createSyncOutboxStore(
  storage: SyncOutboxStorageAdapter,
  options?: { readonly jitter?: boolean | undefined },
): SyncOutboxStore {
  const manager = new OutboxManager(storage, {});
  const retryPolicy = new DefaultRetryPolicy(Number.POSITIVE_INFINITY, options?.jitter ?? false);
  let lastCreatedAtMs = 0;
  let localEnqueueSeq = 0;

  return {
    async enqueue(input: SyncClientMutateInput): Promise<PersistedOutboxEntry> {
      const now = Date.now();
      const createdAtMs = Math.max(now, lastCreatedAtMs + 1);
      lastCreatedAtMs = createdAtMs;
      localEnqueueSeq += 1;
      const optimistic = [...(input.optimistic ?? [])];

      const tx: OfflineTransaction = {
        id: input.mutationId,
        mutationFnName: "sync.mutate",
        mutations: [],
        keys: ["sync"],
        idempotencyKey: input.mutationId,
        createdAt: new Date(createdAtMs),
        retryCount: 0,
        nextAttemptAt: 0,
        metadata: {
          enqueueSeq: localEnqueueSeq,
          mutationId: input.mutationId,
          type: input.type,
          payload: input.payload,
          optimistic,
        },
        version: 1,
      };
      await manager.add(tx);
      return {
        mutationId: input.mutationId,
        type: input.type,
        payload: input.payload,
        optimistic,
        enqueueSeq: localEnqueueSeq,
        createdAtMs,
        retryCount: 0,
        nextAttemptAt: 0,
      };
    },

    async list(): Promise<PersistedOutboxEntry[]> {
      const all = await manager.getAll();
      const entries: PersistedOutboxEntry[] = [];
      for (const tx of all) {
        const entry = toPersistedOutboxEntry(tx);
        if (entry) {
          entries.push(entry);
          if (entry.createdAtMs > lastCreatedAtMs) {
            lastCreatedAtMs = entry.createdAtMs;
          }
          if (entry.enqueueSeq > localEnqueueSeq) {
            localEnqueueSeq = entry.enqueueSeq;
          }
        }
      }
      entries.sort((a, b) =>
        a.createdAtMs !== b.createdAtMs
          ? a.createdAtMs - b.createdAtMs
          : a.enqueueSeq - b.enqueueSeq,
      );
      return entries;
    },

    async remove(mutationId: string): Promise<void> {
      await manager.remove(mutationId);
    },

    async recordRetry(mutationId: string, error: Error): Promise<number> {
      const existing = await manager.get(mutationId);
      if (!existing) return Date.now();
      const delay = Math.max(0, retryPolicy.calculateDelay(existing.retryCount));
      const nextAttemptAt = Date.now() + delay;
      await manager.update(mutationId, {
        retryCount: existing.retryCount + 1,
        nextAttemptAt,
        lastError: {
          name: error.name,
          message: error.message,
          ...(error.stack !== undefined && { stack: error.stack }),
        },
      });
      return nextAttemptAt;
    },

    async resetRetryDelays(): Promise<void> {
      const all = await manager.getAll();
      for (const tx of all) {
        if (tx.nextAttemptAt > 0) {
          try {
            await manager.update(tx.id, { nextAttemptAt: 0 });
          } catch {
            // Entry may have been settled concurrently.
          }
        }
      }
    },

    async clear(): Promise<void> {
      await manager.clear();
    },

    async count(): Promise<number> {
      return manager.count();
    },
  };
}
