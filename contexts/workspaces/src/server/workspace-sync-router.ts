import { implement, type ORPCErrorConstructorMap, type Router } from "@orpc/server";
import { HibernationEventIterator } from "@orpc/server/hibernation";

import {
  workspaceSyncContract,
  type WorkspacePullOutput,
  type WorkspaceSnapshotCollection,
  type WorkspaceSyncContract,
  type WorkspaceSyncErrorMap,
  type WorkspaceSyncEvent,
} from "../sync-contract.ts";
import { WorkspaceStoreError, type WorkspaceStoreKernel } from "./workspace-store-kernel.ts";
import type { WorkspaceSyncAdapter } from "./workspace-sync-adapter.ts";

// Shared oRPC router for `WorkspaceStore` (ADR-0044, ADR-0059).
// Served identically over WebSocket hibernation (`@orpc/server/websocket` + `HibernationPlugin`)
// and over HTTP (`@orpc/server/fetch`).

export interface WorkspaceSyncRpcContext {
  readonly recoveryGeneration?: number | undefined;
  readonly kernel: WorkspaceStoreKernel;
  readonly executeMutation?: WorkspaceStoreKernel["executeMutation"];
  readonly accountId: string | undefined;
  /** Converts for the contract version that this client speaks. */
  readonly adapter: WorkspaceSyncAdapter;
  readonly socketId?: string | undefined;
  /** Called by `sync` once the HibernationEventIterator assigns its stream id. */
  readonly onSyncStreamOpened?:
    | ((streamId: string, initial: WorkspacePullOutput) => void)
    | undefined;
}

const syncOs = implement(workspaceSyncContract).$context<WorkspaceSyncRpcContext>();

function mapStoreError(
  error: unknown,
  errors: ORPCErrorConstructorMap<WorkspaceSyncErrorMap>,
): never {
  if (error instanceof WorkspaceStoreError) {
    switch (error.code) {
      case "UNAUTHORIZED":
        throw errors.UNAUTHORIZED({ message: error.message });
      case "NOT_FOUND":
        throw errors.NOT_FOUND({ message: error.message });
      case "FORBIDDEN":
        throw errors.FORBIDDEN({ message: error.message, data: error.data });
      case "GUEST_READ_ONLY":
        throw errors.GUEST_READ_ONLY({ message: error.message });
      case "INVALID_MUTATION":
        throw errors.INVALID_MUTATION({ message: error.message, data: error.data });
      case "CONFLICT":
        throw errors.CONFLICT({ message: error.message, data: error.data });
      case "STORE_UNAVAILABLE":
        throw errors.STORE_UNAVAILABLE({ message: error.message });
    }
  }
  throw error;
}

/**
 * Rows up to this many characters share one frame. Long bodies stay far below the socket limit, and
 * a client that reads a frame never blocks its page for long.
 */
const CHUNK_TEXT_LIMIT = 128 * 1_024;

/** Counts the text of a row without serializing it a second time. */
function rowTextLength(row: unknown): number {
  if (typeof row !== "object" || row === null) return 0;
  let length = 0;
  for (const value of Object.values(row)) if (typeof value === "string") length += value.length;
  return length;
}

function countRows(collections: WorkspaceSnapshotCollection[]): number {
  return collections.reduce((sum, { items }) => sum + items.length, 0);
}

function* chunkRows(rows: readonly unknown[], chunkSize: number): Generator<unknown[]> {
  let chunk: unknown[] = [];
  let text = 0;
  for (const row of rows) {
    const length = rowTextLength(row);
    if (chunk.length > 0 && (chunk.length >= chunkSize || text + length > CHUNK_TEXT_LIMIT)) {
      yield chunk;
      chunk = [];
      text = 0;
    }
    chunk.push(row);
    text += length;
  }
  if (chunk.length > 0) yield chunk;
}

/** Converts an initial `pull()` result into the ordered stream of `WorkspaceSyncEvent` frames. */
export function buildInitialSyncEvents(
  initial: WorkspacePullOutput,
  chunkSize = 1_000,
): WorkspaceSyncEvent[] {
  const events: WorkspaceSyncEvent[] = [];
  if (initial.mode === "snapshot") {
    const primary = initial.collections.filter(({ deferred }) => !deferred);
    const deferred = initial.collections.filter((collection) => collection.deferred);
    const pushChunks = (collections: WorkspaceSnapshotCollection[]) => {
      for (const { collection, items } of collections)
        for (const chunk of chunkRows(items, chunkSize))
          events.push({ type: "snapshot_chunk", collection, items: chunk });
    };
    events.push({
      type: "snapshot_start",
      seq: initial.seq,
      workspaceKey: initial.workspaceKey,
      role: initial.role,
      totalCount: countRows(primary),
    });
    pushChunks(primary);
    if (deferred.length > 0) {
      events.push({
        type: "snapshot_deferred",
        collections: deferred.map(({ collection }) => collection),
        totalCount: countRows(deferred),
      });
      pushChunks(deferred);
    }
    events.push({ type: "snapshot_end", seq: initial.seq });
  } else {
    for (const change of initial.changes) {
      events.push({ type: "delta", change });
    }
  }
  events.push({
    type: "caught_up",
    seq: initial.seq,
    workspaceKey: initial.workspaceKey,
    role: initial.role,
  });
  return initial.recoveryGeneration === undefined
    ? events
    : events.map((event) =>
        Object.assign(event, { recoveryGeneration: initial.recoveryGeneration }),
      );
}

/** Only v4/v5 on an original binding have no generation in the RPC envelope. */
function verifyGeneration(
  input: { readonly recoveryGeneration?: number | undefined },
  context: WorkspaceSyncRpcContext,
  errors: ORPCErrorConstructorMap<WorkspaceSyncErrorMap>,
) {
  if (input.recoveryGeneration !== context.recoveryGeneration)
    throw errors.CONFLICT({
      message: "Recovery generation changed. Reconnect to refresh this Workspace.",
    });
  return context.recoveryGeneration === undefined
    ? {}
    : { recoveryGeneration: context.recoveryGeneration };
}
export const workspaceSyncRouter: Router<WorkspaceSyncContract, WorkspaceSyncRpcContext> =
  syncOs.router({
    sync: syncOs.sync.handler(async ({ input, context, errors }) => {
      if (!context.accountId) throw errors.UNAUTHORIZED();
      const stamp = verifyGeneration(input, context, errors);
      let initial: WorkspacePullOutput;
      try {
        initial = {
          ...stamp,
          ...context.adapter.pullOutput(
            await context.kernel.pull({ accountId: context.accountId, sinceSeq: input.sinceSeq }),
          ),
        };
      } catch (error) {
        mapStoreError(error, errors);
      }

      if (context.onSyncStreamOpened) {
        const register = context.onSyncStreamOpened;
        return new HibernationEventIterator<WorkspaceSyncEvent>((id) => {
          register(id, initial);
        });
      }

      // Non-hibernation fallback (e.g. HTTP SSE streaming).
      const events = buildInitialSyncEvents(initial);
      return (async function* streamInitial() {
        for (const event of events) {
          yield event;
        }
      })();
    }),
    mutate: syncOs.mutate.handler(async ({ input, context, errors }) => {
      if (!context.accountId) throw errors.UNAUTHORIZED();
      const stamp = verifyGeneration(input, context, errors);
      try {
        const execute =
          context.executeMutation ?? context.kernel.executeMutation.bind(context.kernel);
        const output = await execute({
          accountId: context.accountId,
          ...context.adapter.mutation(input),
          contractVersion: context.adapter.version,
          ...(context.socketId !== undefined && { excludeSocketId: context.socketId }),
        });
        return { ...context.adapter.mutationOutput(input.type, output), ...stamp };
      } catch (error) {
        mapStoreError(error, errors);
      }
    }),
    pull: syncOs.pull.handler(async ({ input, context, errors }) => {
      if (!context.accountId) throw errors.UNAUTHORIZED();
      const stamp = verifyGeneration(input, context, errors);
      try {
        return {
          ...stamp,
          ...context.adapter.pullOutput(
            await context.kernel.pull({ accountId: context.accountId, ...input }),
          ),
        };
      } catch (error) {
        mapStoreError(error, errors);
      }
    }),
    query: syncOs.query.handler(async ({ input, context, errors }) => {
      if (!context.accountId) throw errors.UNAUTHORIZED();
      const stamp = verifyGeneration(input, context, errors);
      try {
        const result = await context.kernel.query({
          accountId: context.accountId,
          type: input.type,
          payload: input.payload,
        });
        return { ...stamp, result: context.adapter.queryResult(input.type, result) };
      } catch (error) {
        mapStoreError(error, errors);
      }
    }),
  });
