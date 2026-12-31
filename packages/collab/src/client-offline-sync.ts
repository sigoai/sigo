// Incremental state-vector offline sync client (ADR-0069, SIGO-800).
// Keeps all Yjs encoding/decoding and 3-way compaction replay strictly inside `@sigo/collab`.
import { fromBase64, toBase64 } from "lib0/buffer";
import * as Y from "yjs";

import { replayGenerationDiff } from "./client-generation-replay.ts";
import {
  collabBinding,
  getDefaultCollabPersistence,
  sameDocument,
  type CollabPersistedDocument,
  type CollabPersistencePort,
} from "./client-persistence.ts";
import { computeDeleteSetDigest } from "./offline-sync-digest.ts";
import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  collabRoomSyncPath,
  collabRoomSyncResponseSchema,
  type CollabRoomSyncRequest,
  type CollabRoomSyncResponse,
} from "./schema.ts";
import { deriveCollabBodyStats, yDocReadTitle } from "./title-fragment.ts";

type OfflineSyncFailure =
  | "unauthorized"
  | "not_found"
  | "read_only"
  | "size_limit_exceeded"
  | "network"
  | "local_change";

export class CollabOfflineSyncError extends Error {
  readonly code: OfflineSyncFailure;
  readonly status?: number | undefined;

  constructor(code: OfflineSyncFailure, message: string, status?: number) {
    super(message);
    this.name = "CollabOfflineSyncError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export interface SyncOfflineCollabDocumentOptions {
  readonly workspaceId: string;
  readonly roomId: string;
  readonly serviceOrigin: string;
  readonly getToken: () => string | null | Promise<string | null>;
  readonly persistence?: CollabPersistencePort | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface CollabOfflineSyncResult {
  readonly kind: "up_to_date" | "delta" | "stale_generation_replayed";
  readonly changed: boolean;
  readonly generation: number;
  readonly pushed: boolean;
  readonly title: string;
  readonly plainText: string;
}

function readDocSummary(doc: Y.Doc): { readonly title: string; readonly plainText: string } {
  return {
    title: yDocReadTitle(doc),
    plainText: deriveCollabBodyStats(doc, "").plainText,
  };
}

function computePendingLocalUpdate(
  localDoc: Y.Doc,
  record: CollabPersistedDocument | null,
): Uint8Array | null {
  if (!record || record.state.byteLength <= 2) return null;
  if (!record.syncedBase || record.syncedBase.byteLength <= 2) {
    return record.state;
  }
  const baseDoc = new Y.Doc();
  try {
    Y.applyUpdate(baseDoc, record.syncedBase);
    const diff = Y.encodeStateAsUpdate(localDoc, Y.encodeStateVector(baseDoc));
    return diff.byteLength > 2 ? diff : null;
  } finally {
    baseDoc.destroy();
  }
}

export async function postSyncRequest(
  recoveryGeneration: number,
  url: string,
  token: string,
  body: CollabRoomSyncRequest,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<CollabRoomSyncResponse> {
  signal?.throwIfAborted();
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION),
      "x-sigo-recovery-generation": String(recoveryGeneration),
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    ...(signal && { signal }),
  });

  if (!response.ok) {
    const code =
      response.status === 401
        ? "unauthorized"
        : response.status === 403
          ? "read_only"
          : response.status === 404
            ? "not_found"
            : response.status === 413
              ? "size_limit_exceeded"
              : "network";
    throw new CollabOfflineSyncError(
      code,
      `Offline sync failed with status ${String(response.status)}.`,
      response.status,
    );
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new CollabOfflineSyncError("network", "Malformed offline sync response.");
  }
  const parsed = collabRoomSyncResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new CollabOfflineSyncError("network", "Invalid offline sync response payload.");
  }
  signal?.throwIfAborted();
  return parsed.data;
}

async function loadDocument(
  persistence: CollabPersistencePort,
  workspaceId: string,
  roomId: string,
): Promise<CollabPersistedDocument | null> {
  if (persistence.loadRecord) return persistence.loadRecord(workspaceId, roomId);
  const state = await persistence.load(workspaceId, roomId);
  return state ? { state } : null;
}

/**
 * Syncs one offline-retained collaborative body against `CollabRoom` using its local Yjs state vector
 * and room generation:
 * - Unchanged bodies return `up_to_date` without downloading body bytes.
 * - Changed bodies apply only the delta and atomically persist the complete state.
 * - Compaction (`stale_generation`) runs 3-way `blockId` + `title` replay against `syncedBase` and pushes local edits.
 * - Aborted or failed requests never persist partial state.
 */
export async function syncOfflineCollabDocument(
  options: SyncOfflineCollabDocumentOptions,
): Promise<CollabOfflineSyncResult> {
  const binding = collabBinding(options.workspaceId, options.serviceOrigin);
  const generation = binding?.scope.recoveryGeneration ?? 1;
  const signal = binding
    ? AbortSignal.any([binding.controller.signal, ...(options.signal ? [options.signal] : [])])
    : options.signal;
  const persistence = options.persistence ?? getDefaultCollabPersistence(options.workspaceId);
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = await options.getToken();
  if (!token) {
    throw new CollabOfflineSyncError("unauthorized", "Authentication token unavailable.");
  }

  const { workspaceId, roomId } = options;
  const record = await loadDocument(persistence, workspaceId, roomId);
  const persistCompleteDoc = async (state: Uint8Array, generation: number) => {
    const next = { state, generation, syncedBase: state };
    signal?.throwIfAborted();
    // A live editor or a deletion can overtake the download. Do not replace
    // that newer local state with a response to the earlier state vector.
    if (persistence.saveIfUnchanged) {
      if (await persistence.saveIfUnchanged(workspaceId, roomId, record, next, signal)) return;
      signal?.throwIfAborted();
    } else {
      const current = await loadDocument(persistence, workspaceId, roomId);
      signal?.throwIfAborted();
      if (sameDocument(current, record)) {
        if (persistence.saveRecord) await persistence.saveRecord(workspaceId, roomId, next);
        else await persistence.save(workspaceId, roomId, state);
        return;
      }
    }
    throw new CollabOfflineSyncError(
      "local_change",
      "The document changed during sync. Try again.",
    );
  };

  const localDoc = new Y.Doc();
  try {
    if (record && record.state.byteLength > 0) {
      Y.applyUpdate(localDoc, record.state);
    }

    const pendingLocalUpdate = computePendingLocalUpdate(localDoc, record);
    const hasSyncedGeneration = record !== null && record.generation !== undefined;
    let deleteSetHash: string | undefined;
    if (hasSyncedGeneration) {
      if (record.syncedBase && record.syncedBase.byteLength > 0) {
        const baseDoc = new Y.Doc();
        try {
          Y.applyUpdate(baseDoc, record.syncedBase);
          deleteSetHash = await computeDeleteSetDigest(baseDoc);
        } finally {
          baseDoc.destroy();
        }
      } else {
        deleteSetHash = await computeDeleteSetDigest(localDoc);
      }
    }
    const requestBody: CollabRoomSyncRequest = {
      ...(binding && { accountId: binding.scope.accountId }),
      ...(hasSyncedGeneration && {
        stateVector: toBase64(Y.encodeStateVector(localDoc)),
        generation: record.generation,
        ...(deleteSetHash !== undefined && { deleteSetHash }),
      }),
      ...(pendingLocalUpdate !== null && { update: toBase64(pendingLocalUpdate) }),
    };

    const url = `${options.serviceOrigin}${collabRoomSyncPath(options.workspaceId, options.roomId)}`;
    const firstResponse = await postSyncRequest(
      generation,
      url,
      token,
      requestBody,
      fetchImpl,
      signal,
    );

    if (firstResponse.kind === "up_to_date") {
      if (firstResponse.pushed || !record?.syncedBase) {
        const latestState = Y.encodeStateAsUpdate(localDoc);
        await persistCompleteDoc(latestState, firstResponse.generation);
      }
      const summary = readDocSummary(localDoc);
      return {
        kind: "up_to_date",
        changed: false,
        generation: firstResponse.generation,
        pushed: firstResponse.pushed,
        ...summary,
      };
    }

    if (firstResponse.kind === "delta") {
      const deltaBytes = fromBase64(firstResponse.update);
      if (deltaBytes.byteLength > 0) {
        Y.applyUpdate(localDoc, deltaBytes);
      }
      const mergedState = Y.encodeStateAsUpdate(localDoc);
      await persistCompleteDoc(mergedState, firstResponse.generation);
      const summary = readDocSummary(localDoc);
      return {
        kind: "delta",
        changed: true,
        generation: firstResponse.generation,
        pushed: firstResponse.pushed,
        ...summary,
      };
    }

    // `stale_generation`: hydrate new generation, replay local diff by blockId + title, and push if changed.
    const recoveryDoc = new Y.Doc();
    try {
      const newGenState = fromBase64(firstResponse.state);
      if (newGenState.byteLength > 0) {
        Y.applyUpdate(recoveryDoc, newGenState);
      }
      const beforeReplayVector = Y.encodeStateVector(recoveryDoc);
      const replay = replayGenerationDiff({
        baseState: record?.syncedBase ?? null,
        localState: record?.state ?? new Uint8Array(0),
        targetDoc: recoveryDoc,
      });

      let pushed = false;
      if (replay.applied) {
        const replayDelta = Y.encodeStateAsUpdate(recoveryDoc, beforeReplayVector);
        if (replayDelta.byteLength > 2) {
          const pushResponse = await postSyncRequest(
            generation,
            url,
            token,
            {
              ...(binding && { accountId: binding.scope.accountId }),
              stateVector: toBase64(Y.encodeStateVector(recoveryDoc)),
              generation: firstResponse.generation,
              update: toBase64(replayDelta),
            },
            fetchImpl,
            signal,
          );
          if (pushResponse.kind === "delta") {
            const extraDelta = fromBase64(pushResponse.update);
            if (extraDelta.byteLength > 0) {
              Y.applyUpdate(recoveryDoc, extraDelta);
            }
            pushed = pushResponse.pushed;
          } else if (pushResponse.kind === "up_to_date") {
            pushed = pushResponse.pushed;
          } else {
            throw new CollabOfflineSyncError(
              "network",
              "Room generation changed again during compaction replay.",
            );
          }
        }
      }

      const finalState = Y.encodeStateAsUpdate(recoveryDoc);
      await persistCompleteDoc(finalState, firstResponse.generation);
      const summary = readDocSummary(recoveryDoc);
      return {
        kind: "stale_generation_replayed",
        changed: true,
        generation: firstResponse.generation,
        pushed,
        ...summary,
      };
    } finally {
      recoveryDoc.destroy();
    }
  } finally {
    localDoc.destroy();
  }
}
