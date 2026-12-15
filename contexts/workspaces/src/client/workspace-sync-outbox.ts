import { ORPCError } from "@orpc/client";
import {
  DefaultRetryPolicy,
  NonRetriableError,
  OutboxManager,
  type OfflineTransaction,
} from "@tanstack/offline-transactions";
import { z } from "zod";

import {
  WORKSPACE_SYNC_ERROR_CODES,
  type WorkspaceMutateInput,
  type WorkspaceSyncErrorCode,
} from "../sync-contract.ts";
import type { WorkspaceSyncOutboxStorageAdapter } from "./workspace-sync-idb.ts";
import {
  workspacePatchConditionSchema,
  type WorkspacePatchCondition,
} from "./workspace-sync-patch.ts";

// Persistent FIFO mutation outbox built on `@tanstack/offline-transactions` (`OutboxManager`,
// `DefaultRetryPolicy`, `NonRetriableError`) backed by IndexedDB storage (ADR-0059, SIGO-650).

export type WorkspaceOptimisticOp =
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
      readonly when?: readonly WorkspacePatchCondition[] | undefined;
    };

export const workspaceOptimisticOpSchema: z.ZodType<WorkspaceOptimisticOp> = z.discriminatedUnion(
  "op",
  [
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
      when: z.array(workspacePatchConditionSchema).optional(),
    }),
  ],
);

export { workspacePatchConditionSchema, type WorkspacePatchCondition };

export interface WorkspaceClientMutateInput extends WorkspaceMutateInput {
  readonly optimistic?: readonly WorkspaceOptimisticOp[] | undefined;
  /** Resume a durable operation without replacing its originally enqueued intent. */
  readonly resume?: boolean | undefined;
}

const syncErrorCodeSchema: z.ZodEnum<{
  UNAUTHORIZED: "UNAUTHORIZED";
  NOT_FOUND: "NOT_FOUND";
  FORBIDDEN: "FORBIDDEN";
  GUEST_READ_ONLY: "GUEST_READ_ONLY";
  INVALID_MUTATION: "INVALID_MUTATION";
  CONFLICT: "CONFLICT";
  STORE_UNAVAILABLE: "STORE_UNAVAILABLE";
}> = z.enum([
  WORKSPACE_SYNC_ERROR_CODES.unauthorized,
  WORKSPACE_SYNC_ERROR_CODES.notFound,
  WORKSPACE_SYNC_ERROR_CODES.forbidden,
  WORKSPACE_SYNC_ERROR_CODES.guestReadOnly,
  WORKSPACE_SYNC_ERROR_CODES.invalidMutation,
  WORKSPACE_SYNC_ERROR_CODES.conflict,
  WORKSPACE_SYNC_ERROR_CODES.storeUnavailable,
]);

export const workspaceMutationRejectionSchema: z.ZodObject<{
  mutationId: z.ZodString;
  type: z.ZodString;
  payload: z.ZodUnknown;
  code: typeof syncErrorCodeSchema;
  reason: z.ZodString;
  data: z.ZodOptional<z.ZodUnknown>;
}> = z.object({
  mutationId: z.string().min(1),
  type: z.string().min(1),
  payload: z.unknown(),
  code: syncErrorCodeSchema,
  reason: z.string(),
  data: z.unknown().optional(),
});

export type WorkspaceMutationRejection = z.infer<typeof workspaceMutationRejectionSchema>;

/** Typed error thrown when `WorkspaceStore` permanently rejects a mutation (e.g. deleted entity or Guest role). */
export class WorkspaceSyncMutationRejectedError extends NonRetriableError {
  readonly rejection: WorkspaceMutationRejection;
  readonly code: WorkspaceSyncErrorCode;
  readonly mutationId: string;
  readonly reason: string;
  readonly data?: unknown;

  constructor(rejection: WorkspaceMutationRejection) {
    super(rejection.reason || rejection.code);
    this.name = "WorkspaceSyncMutationRejectedError";
    this.rejection = rejection;
    this.code = rejection.code;
    this.mutationId = rejection.mutationId;
    this.reason = rejection.reason;
    if (rejection.data !== undefined) {
      this.data = rejection.data;
    }
  }
}

const PERMANENT_REJECTION_CODES = new Set<WorkspaceSyncErrorCode>([
  WORKSPACE_SYNC_ERROR_CODES.forbidden,
  WORKSPACE_SYNC_ERROR_CODES.guestReadOnly,
  WORKSPACE_SYNC_ERROR_CODES.notFound,
  WORKSPACE_SYNC_ERROR_CODES.invalidMutation,
  WORKSPACE_SYNC_ERROR_CODES.conflict,
]);

const codedErrorSchema = z.object({
  code: syncErrorCodeSchema,
  message: z.string().optional(),
  data: z.unknown().optional(),
});

/**
 * Classifies an error from `WorkspaceStore` into a permanent `WorkspaceMutationRejection`
 * (which must roll back locally and be removed from the outbox) or `null` if the failure is transient
 * and should remain queued for retry on reconnect.
 */
export function classifyWorkspaceMutationRejection(
  error: unknown,
  input: { readonly mutationId: string; readonly type: string; readonly payload: unknown },
): WorkspaceMutationRejection | null {
  if (error instanceof WorkspaceSyncMutationRejectedError) {
    return error.rejection;
  }
  if (error instanceof ORPCError) {
    const parsedCode = syncErrorCodeSchema.safeParse(error.code);
    if (parsedCode.success && PERMANENT_REJECTION_CODES.has(parsedCode.data)) {
      return {
        mutationId: input.mutationId,
        type: input.type,
        payload: input.payload,
        code: parsedCode.data,
        reason: error.message || parsedCode.data,
        ...(error.data !== undefined && { data: error.data }),
      };
    }
    return null;
  }
  const parsed = codedErrorSchema.safeParse(error);
  if (parsed.success && PERMANENT_REJECTION_CODES.has(parsed.data.code)) {
    return {
      mutationId: input.mutationId,
      type: input.type,
      payload: input.payload,
      code: parsed.data.code,
      reason: parsed.data.message || parsed.data.code,
      ...(parsed.data.data !== undefined && { data: parsed.data.data }),
    };
  }
  return null;
}

const outboxMetadataSchema = z.object({
  enqueueSeq: z.number().int().min(0),
  mutationId: z.string().min(1),
  type: z.string().min(1),
  payload: z.unknown(),
  optimistic: z.array(workspaceOptimisticOpSchema),
  archivedRejection: workspaceMutationRejectionSchema.optional(),
});

export interface PersistedOutboxEntry {
  readonly mutationId: string;
  readonly type: string;
  readonly payload: unknown;
  readonly optimistic: readonly WorkspaceOptimisticOp[];
  readonly enqueueSeq: number;
  readonly createdAtMs: number;
  readonly retryCount: number;
  readonly nextAttemptAt: number;
}

export interface WorkspaceOutboxStore {
  enqueue(input: WorkspaceClientMutateInput): Promise<boolean>;
  find(mutationId: string): Promise<PersistedOutboxEntry | WorkspaceMutationRejection | null>;
  list(): Promise<PersistedOutboxEntry[]>;
  remove(mutationId: string): Promise<void>;
  archive(rejection: WorkspaceMutationRejection): Promise<void>;
  listArchived(): Promise<WorkspaceMutationRejection[]>;
  recordRetry(mutationId: string, error: Error): Promise<number>;
  resetRetryDelays(): Promise<void>;
  clear(): Promise<void>;
  count(): Promise<number>;
}

/** Creates an in-memory `WorkspaceSyncOutboxStorageAdapter` for environments without IndexedDB. */
export function createMemoryOutboxStorage(): WorkspaceSyncOutboxStorageAdapter {
  const entries = new Map<string, string>();
  return {
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => {
      entries.set(key, value);
    },
    setIfAbsent: async (key, value) => {
      if (entries.has(key)) return false;
      entries.set(key, value);
      return true;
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
  if (!parsed.success || parsed.data.archivedRejection) return null;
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
 * to store strictly ordered per-Workspace mutations with Zod validation on reads.
 */
export function createWorkspaceOutboxStore(
  storage: WorkspaceSyncOutboxStorageAdapter,
  options?: { readonly jitter?: boolean | undefined },
): WorkspaceOutboxStore {
  const manager = new OutboxManager(storage, {});
  const retryPolicy = new DefaultRetryPolicy(Number.POSITIVE_INFINITY, options?.jitter ?? false);
  let lastCreatedAtMs = 0;
  let localEnqueueSeq = 0;

  return {
    async enqueue(input: WorkspaceClientMutateInput): Promise<boolean> {
      const now = Date.now();
      const createdAtMs = Math.max(now, lastCreatedAtMs + 1);
      lastCreatedAtMs = createdAtMs;
      localEnqueueSeq += 1;
      const optimistic = [...(input.optimistic ?? [])];

      const tx: OfflineTransaction = {
        id: input.mutationId,
        mutationFnName: "workspace.mutate",
        mutations: [],
        keys: ["workspace"],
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
      if (!input.resume) {
        await manager.add(tx);
        return true;
      }
      // Serialize through the library's normal format and atomically keep any entry
      // another tab added after this tab's lookup.
      let inserted = false;
      const conditional = new OutboxManager(
        {
          ...storage,
          set: async (key, value) => {
            inserted = await storage.setIfAbsent(key, value);
          },
        },
        {},
      );
      await conditional.add(tx);
      return inserted;
    },

    async find(mutationId) {
      const existing = await manager.get(mutationId);
      if (!existing) return null;
      const parsed = outboxMetadataSchema.safeParse(existing.metadata);
      return parsed.data?.archivedRejection ?? toPersistedOutboxEntry(existing);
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

    async archive(rejection) {
      const existing = await manager.get(rejection.mutationId);
      if (!existing) return;
      await manager.update(rejection.mutationId, {
        metadata: { ...existing.metadata, archivedRejection: rejection },
      });
    },

    async listArchived() {
      const archived: WorkspaceMutationRejection[] = [];
      for (const tx of await manager.getAll()) {
        const parsed = outboxMetadataSchema.safeParse(tx.metadata);
        if (parsed.success && parsed.data.archivedRejection) {
          archived.push(parsed.data.archivedRejection);
        }
      }
      return archived;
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
      return (await this.list()).length;
    },
  };
}
