import {
  oc,
  type,
  type ContractProcedure,
  type ErrorMapItem,
  type Meta,
  type Schema,
} from "@orpc/contract";
import { z } from "zod";

import type { WorkspaceRole } from "./contract.ts";
import { recoveryGenerationSchema } from "./contract/recovery.ts";
import {
  WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION,
  WORKSPACE_SYNC_CONTRACT_VERSION,
} from "./contract/sync-contract-version.ts";

// Sync protocol contract for per-Workspace `WorkspaceStore` Durable Objects (ADR-0044, ADR-0059).
// Used on the API origin over WebSocket hibernation (`/v1/workspaces/:id/sync`) and over HTTP RPC
// (`/v1/workspaces/:id/sync/rpc/*`) against the same oRPC handler.

const SYNC_WORKSPACES_PATH = "/v1/workspaces";
const syncRoleSchema: z.ZodEnum<{ owner: "owner"; member: "member"; guest: "guest" }> = z.enum([
  "owner",
  "member",
  "guest",
]);

const SYNC_PROTOCOL_PREFIX = "sigo-workspace-sync.v";

/** WebSocket subprotocol negotiated on `/v1/workspaces/:id/sync`; it states the contract version (ADR-0090). */
export const WORKSPACE_SYNC_PROTOCOL: string = workspaceSyncProtocol(
  WORKSPACE_SYNC_CONTRACT_VERSION,
);

/** The WebSocket subprotocol of one contract version. */
export function workspaceSyncProtocol(version: number): string {
  return `${SYNC_PROTOCOL_PREFIX}${String(version)}`;
}

/** Request header stating the contract version of `/v1/workspaces/:id/sync/rpc/*` calls. */
export const WORKSPACE_SYNC_CONTRACT_HEADER = "Sigo-Sync-Contract";

/** Close code and reason sent after `upgrade_required`, beside `4403` (access ended) and `4404` (gone). */
export const WORKSPACE_SYNC_MISMATCH_CLOSE_CODE = 4426;
export const WORKSPACE_SYNC_MISMATCH_REASON = "sync_contract_mismatch";

/** Finds the sync subprotocol a client offered in `Sec-WebSocket-Protocol`, whatever its version. */
export function readOfferedSyncProtocol(protocols: string | null): string | undefined {
  return protocols
    ?.split(",")
    .map((entry) => entry.trim())
    .find(
      (entry) =>
        /^\d+$/.test(entry.slice(SYNC_PROTOCOL_PREFIX.length)) &&
        entry.startsWith(SYNC_PROTOCOL_PREFIX),
    );
}

/** The version in a sync subprotocol or contract header, when the Service serves it. */
export function readServedSyncContractVersion(
  stated: string | null | undefined,
): number | undefined {
  const digits = stated?.startsWith(SYNC_PROTOCOL_PREFIX)
    ? stated.slice(SYNC_PROTOCOL_PREFIX.length)
    : stated;
  if (!digits || !/^[1-9]\d*$/.test(digits)) return undefined;
  const version = Number(digits);
  return version >= WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION &&
    version <= WORKSPACE_SYNC_CONTRACT_VERSION
    ? version
    : undefined;
}

/** Default change-log retention window in `WorkspaceStore` (30 days, ADR-0059). */
export const WORKSPACE_CHANGE_LOG_RETENTION_MS: number = 30 * 24 * 60 * 60 * 1000;

/** Default mutation idempotency retention window in `WorkspaceStore` (7 days, ADR-0059). */
export const WORKSPACE_MUTATION_RETENTION_MS: number = 7 * 24 * 60 * 60 * 1000;

/** WebSocket sync endpoint path for `workspaceId` on the API origin. */
export function workspaceSyncPath(workspaceId: string): string {
  return `${SYNC_WORKSPACES_PATH}/${encodeURIComponent(workspaceId)}/sync`;
}

/** HTTP oRPC base path for `workspaceId` mutations/reads on the API origin. */
export function workspaceSyncRpcBasePath(workspaceId: string): `/${string}` {
  return `${SYNC_WORKSPACES_PATH}/${encodeURIComponent(workspaceId)}/sync/rpc`;
}

export interface WorkspaceSyncRouteMatch {
  readonly workspaceId: string;
  readonly mode: "ws" | "rpc";
}

/**
 * Parses `/v1/workspaces/:id/sync` (WebSocket) and `/v1/workspaces/:id/sync/rpc(/...)` (HTTP oRPC).
 * Returns undefined for other Workspace REST paths.
 */
export function readWorkspaceSyncRoute(pathname: string): WorkspaceSyncRouteMatch | undefined {
  const prefix = `${SYNC_WORKSPACES_PATH}/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const rest = pathname.slice(prefix.length);
  const slashIndex = rest.indexOf("/");
  if (slashIndex <= 0) return undefined;
  const rawId = rest.slice(0, slashIndex);
  const tail = rest.slice(slashIndex);
  let workspaceId: string;
  try {
    workspaceId = decodeURIComponent(rawId);
  } catch {
    return undefined;
  }
  if (!workspaceId) return undefined;
  if (tail === "/sync") return { workspaceId, mode: "ws" };
  if (tail === "/sync/rpc" || tail.startsWith("/sync/rpc/")) {
    return { workspaceId, mode: "rpc" };
  }
  return undefined;
}

export const WORKSPACE_SYNC_ERROR_CODES: {
  readonly unauthorized: "UNAUTHORIZED";
  readonly notFound: "NOT_FOUND";
  readonly forbidden: "FORBIDDEN";
  readonly guestReadOnly: "GUEST_READ_ONLY";
  readonly invalidMutation: "INVALID_MUTATION";
  readonly conflict: "CONFLICT";
  readonly storeUnavailable: "STORE_UNAVAILABLE";
} = {
  unauthorized: "UNAUTHORIZED",
  notFound: "NOT_FOUND",
  forbidden: "FORBIDDEN",
  guestReadOnly: "GUEST_READ_ONLY",
  invalidMutation: "INVALID_MUTATION",
  conflict: "CONFLICT",
  storeUnavailable: "STORE_UNAVAILABLE",
};

export type WorkspaceSyncErrorCode =
  (typeof WORKSPACE_SYNC_ERROR_CODES)[keyof typeof WORKSPACE_SYNC_ERROR_CODES];

export const workspaceChangeOpSchema: z.ZodEnum<{ upsert: "upsert"; delete: "delete" }> = z.enum([
  "upsert",
  "delete",
]);
export type WorkspaceChangeOp = z.infer<typeof workspaceChangeOpSchema>;

export const workspaceChangeRecordSchema: z.ZodObject<{
  seq: z.ZodNumber;
  collection: z.ZodString;
  op: typeof workspaceChangeOpSchema;
  entityId: z.ZodString;
  payload: z.ZodUnknown;
  actorAccountId: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  seq: z.number().int().positive(),
  collection: z.string().min(1),
  op: workspaceChangeOpSchema,
  entityId: z.string().min(1),
  payload: z.unknown(),
  actorAccountId: z.string().nullable(),
  createdAt: z.number().int(),
});
export type WorkspaceChangeRecord = z.infer<typeof workspaceChangeRecordSchema>;

export const workspaceSnapshotCollectionSchema: z.ZodObject<{
  collection: z.ZodString;
  deferred: z.ZodOptional<z.ZodLiteral<true>>;
  items: z.ZodArray<z.ZodUnknown>;
}> = z.object({
  collection: z.string().min(1),
  /** Sent after every other collection: a first view does not need it (ADR-0112). */
  deferred: z.literal(true).optional(),
  items: z.array(z.unknown()),
});
export type WorkspaceSnapshotCollection = z.infer<typeof workspaceSnapshotCollectionSchema>;

/**
 * The only thing a client with another contract version receives: one raw JSON frame before the
 * socket closes, or the body of a `426` RPC response.
 */
export const workspaceUpgradeRequiredSchema: z.ZodObject<{
  type: z.ZodLiteral<"upgrade_required">;
  requiredVersion: z.ZodNumber;
}> = z.object({
  type: z.literal("upgrade_required"),
  requiredVersion: z.number().int().positive(),
});
export type WorkspaceUpgradeRequired = z.infer<typeof workspaceUpgradeRequiredSchema>;

export const workspaceSyncEventSchema: z.ZodDiscriminatedUnion<
  readonly [
    z.ZodObject<{
      recoveryGeneration: z.ZodOptional<z.ZodNumber>;
      type: z.ZodLiteral<"snapshot_start">;
      seq: z.ZodNumber;
      workspaceKey: z.ZodString;
      role: typeof syncRoleSchema;
      totalCount: z.ZodNumber;
    }>,
    z.ZodObject<{
      recoveryGeneration: z.ZodOptional<z.ZodNumber>;
      type: z.ZodLiteral<"snapshot_chunk">;
      collection: z.ZodString;
      items: z.ZodArray<z.ZodUnknown>;
    }>,
    z.ZodObject<{
      recoveryGeneration: z.ZodOptional<z.ZodNumber>;
      type: z.ZodLiteral<"snapshot_deferred">;
      collections: z.ZodArray<z.ZodString>;
      totalCount: z.ZodNumber;
    }>,
    z.ZodObject<{
      recoveryGeneration: z.ZodOptional<z.ZodNumber>;
      type: z.ZodLiteral<"snapshot_end">;
      seq: z.ZodNumber;
    }>,
    z.ZodObject<{
      recoveryGeneration: z.ZodOptional<z.ZodNumber>;
      type: z.ZodLiteral<"delta">;
      change: typeof workspaceChangeRecordSchema;
    }>,
    z.ZodObject<{
      recoveryGeneration: z.ZodOptional<z.ZodNumber>;
      type: z.ZodLiteral<"caught_up">;
      seq: z.ZodNumber;
      workspaceKey: z.ZodString;
      role: typeof syncRoleSchema;
    }>,
    z.ZodObject<{
      recoveryGeneration: z.ZodOptional<z.ZodNumber>;
      type: z.ZodLiteral<"roster_updated">;
      workspaceKey: z.ZodString;
      role: typeof syncRoleSchema;
    }>,
    typeof workspaceUpgradeRequiredSchema,
  ],
  "type"
> = z.discriminatedUnion("type", [
  z.object({
    recoveryGeneration: recoveryGenerationSchema.optional(),
    type: z.literal("snapshot_start"),
    seq: z.number().int().min(0),
    workspaceKey: z.string(),
    /** The first view needs it: it decides what the person may do there. */
    role: syncRoleSchema,
    totalCount: z.number().int().min(0),
  }),
  z.object({
    recoveryGeneration: recoveryGenerationSchema.optional(),
    type: z.literal("snapshot_chunk"),
    collection: z.string().min(1),
    items: z.array(z.unknown()),
  }),
  /**
   * Everything a first view needs has been sent. The chunks up to `snapshot_end` hold only the named
   * collections, which `snapshot_start` left out of `totalCount`.
   */
  z.object({
    recoveryGeneration: recoveryGenerationSchema.optional(),
    type: z.literal("snapshot_deferred"),
    collections: z.array(z.string().min(1)).min(1),
    totalCount: z.number().int().min(0),
  }),
  z.object({
    recoveryGeneration: recoveryGenerationSchema.optional(),
    type: z.literal("snapshot_end"),
    seq: z.number().int().min(0),
  }),
  z.object({
    recoveryGeneration: recoveryGenerationSchema.optional(),
    type: z.literal("delta"),
    change: workspaceChangeRecordSchema,
  }),
  z.object({
    recoveryGeneration: recoveryGenerationSchema.optional(),
    type: z.literal("caught_up"),
    seq: z.number().int().min(0),
    workspaceKey: z.string(),
    role: syncRoleSchema,
  }),
  z.object({
    recoveryGeneration: recoveryGenerationSchema.optional(),
    type: z.literal("roster_updated"),
    workspaceKey: z.string(),
    role: syncRoleSchema,
  }),
  workspaceUpgradeRequiredSchema,
]);
export type WorkspaceSyncEvent = z.infer<typeof workspaceSyncEventSchema>;

export const workspaceSyncInputSchema: z.ZodObject<{
  recoveryGeneration: z.ZodOptional<z.ZodNumber>;
  sinceSeq: z.ZodNumber;
}> = z.object({
  recoveryGeneration: recoveryGenerationSchema.optional(),
  sinceSeq: z.number().int().min(0),
});
export type WorkspaceSyncInput = z.infer<typeof workspaceSyncInputSchema>;

export const workspacePullInputSchema: z.ZodObject<{
  recoveryGeneration: z.ZodOptional<z.ZodNumber>;
  sinceSeq: z.ZodNumber;
  withoutDeferred: z.ZodOptional<z.ZodLiteral<true>>;
}> = workspaceSyncInputSchema.extend({
  /** Leaves the deferred collections out of a snapshot. A replica that asks so is incomplete. */
  withoutDeferred: z.literal(true).optional(),
});
export type WorkspacePullInput = z.infer<typeof workspacePullInputSchema>;

export const workspaceMutateInputSchema: z.ZodObject<{
  recoveryGeneration: z.ZodOptional<z.ZodNumber>;
  mutationId: z.ZodString;
  type: z.ZodString;
  payload: z.ZodUnknown;
}> = z.object({
  recoveryGeneration: recoveryGenerationSchema.optional(),
  mutationId: z.string().min(1).max(128),
  type: z.string().min(1).max(128),
  payload: z.unknown(),
});
export type WorkspaceMutateInput = z.infer<typeof workspaceMutateInputSchema>;

export const workspaceMutateOutputSchema: z.ZodObject<{
  recoveryGeneration: z.ZodOptional<z.ZodNumber>;
  mutationId: z.ZodString;
  seq: z.ZodNumber;
  result: z.ZodUnknown;
  changes: z.ZodArray<typeof workspaceChangeRecordSchema>;
  deduplicated: z.ZodBoolean;
}> = z.object({
  recoveryGeneration: recoveryGenerationSchema.optional(),
  mutationId: z.string(),
  seq: z.number().int().min(0),
  result: z.unknown(),
  changes: z.array(workspaceChangeRecordSchema),
  deduplicated: z.boolean(),
});
export type WorkspaceMutateOutput = z.infer<typeof workspaceMutateOutputSchema>;

export const workspacePullOutputSchema: z.ZodDiscriminatedUnion<
  readonly [
    z.ZodObject<{
      recoveryGeneration: z.ZodOptional<z.ZodNumber>;
      mode: z.ZodLiteral<"delta">;
      seq: z.ZodNumber;
      workspaceKey: z.ZodString;
      role: typeof syncRoleSchema;
      changes: z.ZodArray<typeof workspaceChangeRecordSchema>;
    }>,
    z.ZodObject<{
      recoveryGeneration: z.ZodOptional<z.ZodNumber>;
      mode: z.ZodLiteral<"snapshot">;
      seq: z.ZodNumber;
      workspaceKey: z.ZodString;
      role: typeof syncRoleSchema;
      collections: z.ZodArray<typeof workspaceSnapshotCollectionSchema>;
    }>,
  ],
  "mode"
> = z.discriminatedUnion("mode", [
  z.object({
    recoveryGeneration: recoveryGenerationSchema.optional(),
    mode: z.literal("delta"),
    seq: z.number().int().min(0),
    workspaceKey: z.string(),
    role: syncRoleSchema,
    changes: z.array(workspaceChangeRecordSchema),
  }),
  z.object({
    recoveryGeneration: recoveryGenerationSchema.optional(),
    mode: z.literal("snapshot"),
    seq: z.number().int().min(0),
    workspaceKey: z.string(),
    role: syncRoleSchema,
    collections: z.array(workspaceSnapshotCollectionSchema),
  }),
]);
export type WorkspacePullOutput = z.infer<typeof workspacePullOutputSchema>;

export const workspaceQueryInputSchema: z.ZodObject<{
  recoveryGeneration: z.ZodOptional<z.ZodNumber>;
  type: z.ZodString;
  payload: z.ZodUnknown;
}> = z.object({
  recoveryGeneration: recoveryGenerationSchema.optional(),
  type: z.string().min(1).max(128),
  payload: z.unknown(),
});
export type WorkspaceQueryInput = z.infer<typeof workspaceQueryInputSchema>;

export const workspaceQueryOutputSchema: z.ZodObject<{
  recoveryGeneration: z.ZodOptional<z.ZodNumber>;
  result: z.ZodUnknown;
}> = z.object({
  recoveryGeneration: recoveryGenerationSchema.optional(),
  result: z.unknown(),
});
export type WorkspaceQueryOutput = z.infer<typeof workspaceQueryOutputSchema>;

export type WorkspaceSyncErrorMap = {
  readonly UNAUTHORIZED: ErrorMapItem<Schema<unknown, unknown>>;
  readonly NOT_FOUND: ErrorMapItem<Schema<unknown, unknown>>;
  readonly FORBIDDEN: ErrorMapItem<Schema<unknown, unknown>>;
  readonly GUEST_READ_ONLY: ErrorMapItem<Schema<unknown, unknown>>;
  readonly INVALID_MUTATION: ErrorMapItem<Schema<unknown, unknown>>;
  readonly CONFLICT: ErrorMapItem<Schema<unknown, unknown>>;
  readonly STORE_UNAVAILABLE: ErrorMapItem<Schema<unknown, unknown>>;
};

const syncBase = oc.errors({
  UNAUTHORIZED: { status: 401 },
  NOT_FOUND: { status: 404 },
  FORBIDDEN: { status: 403 },
  GUEST_READ_ONLY: { status: 403 },
  INVALID_MUTATION: { status: 400 },
  CONFLICT: { status: 409 },
  STORE_UNAVAILABLE: { status: 503 },
});

type SyncProcedure<
  TInput extends Schema<unknown, unknown>,
  TOutput extends Schema<unknown, unknown>,
> = ContractProcedure<TInput, TOutput, WorkspaceSyncErrorMap, Meta>;

export type WorkspaceSyncStream = AsyncIteratorObject<WorkspaceSyncEvent>;

export type WorkspaceSyncContract = {
  readonly sync: SyncProcedure<
    typeof workspaceSyncInputSchema,
    Schema<WorkspaceSyncStream, WorkspaceSyncStream>
  >;
  readonly mutate: SyncProcedure<
    typeof workspaceMutateInputSchema,
    typeof workspaceMutateOutputSchema
  >;
  readonly pull: SyncProcedure<typeof workspacePullInputSchema, typeof workspacePullOutputSchema>;
  readonly query: SyncProcedure<
    typeof workspaceQueryInputSchema,
    typeof workspaceQueryOutputSchema
  >;
};

export const workspaceSyncContract: WorkspaceSyncContract = {
  // Use `type<WorkspaceSyncStream>()` instead of runtime `eventIterator(schema)` so oRPC's
  // `HibernationEventIterator` is not wrapped by `mapEventIterator` before `HibernationPlugin` sees it;
  // events are validated explicitly with `workspaceSyncEventSchema` at both send and receive boundaries.
  sync: syncBase.input(workspaceSyncInputSchema).output(type<WorkspaceSyncStream>()),
  mutate: syncBase.input(workspaceMutateInputSchema).output(workspaceMutateOutputSchema),
  pull: syncBase.input(workspacePullInputSchema).output(workspacePullOutputSchema),
  query: syncBase.input(workspaceQueryInputSchema).output(workspaceQueryOutputSchema),
};

export type { WorkspaceRole };
