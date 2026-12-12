import { setTimeout as delay } from "node:timers/promises";

import { createORPCClient, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { ContractRouterClient } from "@orpc/contract";
import {
  WORKSPACE_SYNC_PROTOCOL,
  workspaceKeySchema,
  workspaceSyncEventSchema,
  workspaceSyncPath,
  type WorkspaceChangeRecord,
  type WorkspaceSyncContract,
} from "@sigo/workspaces/contract";

import {
  isReplicaCollection,
  readReplicaEntity,
  type ReplicaChange,
  type ReplicaEntity,
} from "./workspace-replica-entities.ts";
import type { WorkspaceReplicaScope, WorkspaceReplicaStore } from "./workspace-replica-store.ts";

interface ReplicaSyncOptions {
  readonly store: WorkspaceReplicaStore;
  readonly credential: WorkspaceReplicaScope & { readonly bearer: string };
  readonly workspaceId: string;
  readonly signal: AbortSignal;
  readonly onRosterChanged: () => void;
  readonly onRevoked: () => void;
}

type Snapshot = {
  readonly seq: number;
  readonly key: string;
  readonly expected: number;
  readonly entries: ReplicaEntity[];
  loaded: number;
  ended: boolean;
};

class SequenceGap extends Error {}

function projectedChange(change: WorkspaceChangeRecord): ReplicaChange | undefined {
  if (!isReplicaCollection(change.collection)) return;
  if (change.op === "delete")
    return { collection: change.collection, op: "delete", id: change.entityId };
  const entity = readReplicaEntity(change.collection, change.payload);
  if (!entity || entity.id !== change.entityId) throw new Error("Invalid Workspace change.");
  return { op: "upsert" as const, entity };
}

function waitForOpen(socket: WebSocket, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const fail = () => reject(new Error("Workspace sync connection closed."));
    socket.addEventListener("open", () => resolve(), { once: true, signal });
    socket.addEventListener("error", fail, { once: true, signal });
    socket.addEventListener("close", fail, { once: true, signal });
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}

function validateResult(result: "ok" | "unavailable" | "gap") {
  if (result === "gap") throw new SequenceGap("Workspace sync sequence has a gap.");
  if (result === "unavailable") throw new Error("Workspace is unavailable in the replica.");
}

async function streamWorkspace(
  options: ReplicaSyncOptions,
  sinceSeq: number,
  onCaughtUp: () => void,
) {
  const { credential, workspaceId, signal, store } = options;
  const url = new URL(workspaceSyncPath(workspaceId), credential.service);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const connection = new AbortController();
  const socket = new WebSocket(url, [WORKSPACE_SYNC_PROTOCOL, credential.bearer]);
  const close = () => socket.close();
  signal.addEventListener("abort", close, { once: true });
  const deadline = setTimeout(close, 10_000);
  deadline.unref();
  let revoked = false;
  socket.addEventListener("close", (event) => {
    revoked = event.code === 4403 || event.code === 4404;
  });

  let snapshot: Snapshot | undefined;
  try {
    signal.throwIfAborted();
    await waitForOpen(socket, connection.signal);
    const rpc: ContractRouterClient<WorkspaceSyncContract> = createORPCClient(
      new RPCLink({ websocket: socket }),
    );
    // Closing this dedicated socket cancels the stream and any pending RPC.
    const stream = await rpc.sync({ sinceSeq });
    for await (const value of stream) {
      signal.throwIfAborted();
      const event = workspaceSyncEventSchema.parse(value);
      switch (event.type) {
        case "snapshot_start":
          if (snapshot) throw new Error("Unexpected Workspace snapshot.");
          snapshot = {
            seq: event.seq,
            key: workspaceKeySchema.parse(event.workspaceKey),
            expected: event.totalCount,
            entries: [],
            loaded: 0,
            ended: false,
          };
          break;
        case "snapshot_chunk":
          if (!snapshot || snapshot.ended) throw new Error("Unexpected Workspace snapshot chunk.");
          snapshot.loaded += event.items.length;
          for (const item of event.items) {
            const entity = readReplicaEntity(event.collection, item);
            if (entity) snapshot.entries.push(entity);
          }
          break;
        case "snapshot_end":
          if (!snapshot || snapshot.seq !== event.seq || snapshot.loaded !== snapshot.expected)
            throw new Error("Incomplete Workspace snapshot.");
          snapshot.ended = true;
          break;
        case "delta":
          if (snapshot) throw new Error("Workspace changed before its snapshot completed.");
          validateResult(
            store.applyDelta(
              credential,
              workspaceId,
              event.change.seq,
              projectedChange(event.change),
            ),
          );
          break;
        case "caught_up": {
          const metadata = { key: workspaceKeySchema.parse(event.workspaceKey), role: event.role };
          if (snapshot) {
            if (!snapshot.ended || snapshot.seq !== event.seq || snapshot.key !== metadata.key)
              throw new Error("Workspace snapshot did not reach the confirmed sequence.");
            validateResult(
              store.applySnapshot(credential, workspaceId, event.seq, snapshot.entries, metadata),
            );
            snapshot = undefined;
          } else {
            validateResult(store.confirmSync(credential, workspaceId, metadata, event.seq));
          }
          options.onRosterChanged();
          clearTimeout(deadline);
          onCaughtUp();
          break;
        }
        case "roster_updated":
          validateResult(
            store.confirmSync(credential, workspaceId, {
              key: workspaceKeySchema.parse(event.workspaceKey),
              role: event.role,
            }),
          );
          options.onRosterChanged();
          break;
      }
    }
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", close);
    connection.abort();
    socket.close();
    if (revoked && !signal.aborted) options.onRevoked();
  }
}

export async function syncWorkspaceReplica(options: ReplicaSyncOptions): Promise<void> {
  const { store, credential, workspaceId, signal } = options;
  let retryMs = 250;
  let requireSnapshot = false;
  while (!signal.aborted) {
    const sinceSeq = requireSnapshot ? 0 : (store.checkpoint(credential, workspaceId) ?? 0);
    try {
      await streamWorkspace(options, sinceSeq, () => {
        requireSnapshot = false;
        retryMs = 250;
      });
    } catch (error) {
      if (signal.aborted) return;
      if (
        error instanceof ORPCError &&
        (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")
      ) {
        options.onRevoked();
        return;
      }
      if (error instanceof SequenceGap) requireSnapshot = true;
    }
    if (signal.aborted) return;
    await delay(retryMs, undefined, { signal, ref: false }).catch(() => {
      // A revoked membership, logout, or worker shutdown ends the retry timer.
    });
    retryMs = Math.min(retryMs * 2, 15_000);
  }
}
