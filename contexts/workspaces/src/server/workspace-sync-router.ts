import { implement, type ORPCErrorConstructorMap, type Router } from "@orpc/server";
import { HibernationEventIterator } from "@orpc/server/hibernation";

import {
  workspaceSyncContract,
  type WorkspacePullOutput,
  type WorkspaceSyncContract,
  type WorkspaceSyncErrorMap,
  type WorkspaceSyncEvent,
} from "../sync-contract.ts";
import { WorkspaceStoreError, type WorkspaceStoreKernel } from "./workspace-store-kernel.ts";

// Shared oRPC router for `WorkspaceStore` (ADR-0044, ADR-0059).
// Served identically over WebSocket hibernation (`@orpc/server/websocket` + `HibernationPlugin`)
// and over HTTP (`@orpc/server/fetch`).

export interface WorkspaceSyncRpcContext {
  readonly kernel: WorkspaceStoreKernel;
  readonly executeMutation?: WorkspaceStoreKernel["executeMutation"];
  readonly accountId: string | undefined;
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

/** Converts an initial `pull()` result into the ordered stream of `WorkspaceSyncEvent` frames. */
export function buildInitialSyncEvents(
  initial: WorkspacePullOutput,
  chunkSize = 1_000,
): WorkspaceSyncEvent[] {
  const events: WorkspaceSyncEvent[] = [];
  if (initial.mode === "snapshot") {
    const orderedCollections = [
      ...initial.collections.filter((col) => col.phase !== "closed"),
      ...initial.collections.filter((col) => col.phase === "closed"),
    ];
    const totalCount = orderedCollections.reduce((sum, col) => sum + col.items.length, 0);
    events.push({
      type: "snapshot_start",
      seq: initial.seq,
      workspaceKey: initial.workspaceKey,
      totalCount,
    });
    for (const col of orderedCollections) {
      for (let offset = 0; offset < col.items.length; offset += chunkSize) {
        events.push({
          type: "snapshot_chunk",
          collection: col.collection,
          ...(col.phase !== undefined && { phase: col.phase }),
          items: col.items.slice(offset, offset + chunkSize),
        });
      }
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
  return events;
}

export const workspaceSyncRouter: Router<WorkspaceSyncContract, WorkspaceSyncRpcContext> =
  syncOs.router({
    sync: syncOs.sync.handler(async ({ input, context, errors }) => {
      if (!context.accountId) throw errors.UNAUTHORIZED();
      let initial: WorkspacePullOutput;
      try {
        initial = await context.kernel.pull({
          accountId: context.accountId,
          sinceSeq: input.sinceSeq,
        });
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
      try {
        const execute =
          context.executeMutation ?? context.kernel.executeMutation.bind(context.kernel);
        return await execute({
          accountId: context.accountId,
          mutationId: input.mutationId,
          type: input.type,
          payload: input.payload,
          ...(context.socketId !== undefined && { excludeSocketId: context.socketId }),
        });
      } catch (error) {
        mapStoreError(error, errors);
      }
    }),
    pull: syncOs.pull.handler(async ({ input, context, errors }) => {
      if (!context.accountId) throw errors.UNAUTHORIZED();
      try {
        return await context.kernel.pull({
          accountId: context.accountId,
          sinceSeq: input.sinceSeq,
        });
      } catch (error) {
        mapStoreError(error, errors);
      }
    }),
    query: syncOs.query.handler(async ({ input, context, errors }) => {
      if (!context.accountId) throw errors.UNAUTHORIZED();
      try {
        const result = await context.kernel.query({
          accountId: context.accountId,
          type: input.type,
          payload: input.payload,
        });
        return { result };
      } catch (error) {
        mapStoreError(error, errors);
      }
    }),
  });
