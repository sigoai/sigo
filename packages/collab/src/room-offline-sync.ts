// Incremental state-vector offline sync handler for BaseCollabRoom (ADR-0069, SIGO-800).
import { fromBase64, toBase64 } from "lib0/buffer";
import * as Y from "yjs";

import {
  collabStateDigest,
  computeDeleteSetDigest,
  hasMissingServerStructs,
} from "./offline-sync-digest.ts";
import type { CollabAdmissionResult, CollabRoomIdentity } from "./room-support.ts";
import {
  COLLAB_SCHEMA_VERSION,
  collabRoomSyncRequestSchema,
  type CollabRoomSyncRequest,
  type CollabRoomSyncResponse,
} from "./schema.ts";
import { checkAndNormalizeIncomingUpdate, type CollabRoomStorage } from "./server.ts";

export interface OfflineSyncRoomHost {
  getDocument(): Y.Doc;
  readonly collabStorage: CollabRoomStorage;
  isPurged(): boolean;
  resolveIdentity(): CollabRoomIdentity | null;
  admitMember(identity: CollabRoomIdentity, accountId: string): Promise<CollabAdmissionResult>;
  registerRoomWithWorkspace(identity: CollabRoomIdentity, generation?: number): Promise<void>;
  currentGeneration(): number;
  maxStateBytes(): number;
  now(): number;
  scheduleAlarm(now: number): Promise<void>;
  reserveWrite?: ((accountId: string) => Promise<boolean>) | undefined;
}

export type SyncOfflineRoomStateResult =
  | {
      readonly ok: true;
      readonly response: CollabRoomSyncResponse;
    }
  | {
      readonly ok: false;
      readonly code:
        | "not_found"
        | "read_only"
        | "invalid_request"
        | "size_limit_exceeded"
        | "write_unavailable";
      readonly message: string;
    };

function decodeBase64Bytes(raw: string): Uint8Array | null {
  try {
    const bytes = fromBase64(raw);
    return bytes.byteLength > 0 ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * Performs an incremental state-vector sync against the live room `Y.Doc`:
 * - Mismatched `generation` returns `stale_generation` + full new-generation state without applying old-clock updates.
 * - Matching `generation` with no missing updates returns `up_to_date` (zero body payload).
 * - Matching `generation` with missing updates (or initial fetch without `stateVector`) returns `delta`.
 */
export async function syncOfflineRoomState(
  host: OfflineSyncRoomHost,
  accountId: string,
  rawInput: CollabRoomSyncRequest,
): Promise<SyncOfflineRoomStateResult> {
  const parsed = collabRoomSyncRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: "invalid_request", message: "Invalid offline sync request." };
  }
  const { reapply } = parsed.data;
  if (
    (parsed.data.accountId !== undefined && parsed.data.accountId !== accountId) ||
    (reapply && (!parsed.data.update || !parsed.data.generation || !parsed.data.accountId))
  ) {
    return {
      ok: false,
      code: "invalid_request",
      message: "Reopen the room with your current Account.",
    };
  }
  const identity = host.resolveIdentity();
  if (!identity || host.isPurged()) {
    return { ok: false, code: "not_found", message: "Room not found." };
  }
  const admission = await host.admitMember(identity, accountId);
  if (!admission.allowed || host.isPurged()) {
    return { ok: false, code: "not_found", message: "Room not found." };
  }

  const currentGeneration = host.currentGeneration();
  await host.registerRoomWithWorkspace(identity, currentGeneration);

  const liveDoc = host.getDocument();
  const {
    stateVector: rawStateVector,
    deleteSetHash: clientDeleteSetHash,
    generation: clientGeneration,
    update: rawUpdate,
  } = parsed.data;

  // Generation mismatch: return the new generation's full state so the client runs 3-way blockId replay.
  if (clientGeneration !== undefined && clientGeneration !== currentGeneration) {
    return {
      ok: true,
      response: {
        kind: "stale_generation",
        changed: true,
        staleGeneration: true,
        generation: currentGeneration,
        state: toBase64(Y.encodeStateAsUpdate(liveDoc)),
      },
    };
  }

  let clientStateVector: Uint8Array | null = null;
  if (rawStateVector !== undefined) {
    clientStateVector = decodeBase64Bytes(rawStateVector);
    if (!clientStateVector) {
      return { ok: false, code: "invalid_request", message: "Malformed Yjs state vector." };
    }
  }

  let serverDelta: Uint8Array;
  let serverHasChangesForClient = true;
  try {
    if (clientStateVector) {
      const missingStructs = hasMissingServerStructs(liveDoc, clientStateVector);
      const serverDeleteSetHash = await computeDeleteSetDigest(liveDoc);
      const missingDeletes =
        clientDeleteSetHash !== undefined
          ? serverDeleteSetHash !== clientDeleteSetHash
          : Y.encodeStateAsUpdate(liveDoc, Y.encodeStateVector(liveDoc)).byteLength > 2;
      serverHasChangesForClient = missingStructs || missingDeletes;
      serverDelta = serverHasChangesForClient
        ? Y.encodeStateAsUpdate(liveDoc, clientStateVector)
        : new Uint8Array([0, 0]);
    } else {
      serverDelta = Y.encodeStateAsUpdate(liveDoc);
    }
  } catch {
    return { ok: false, code: "invalid_request", message: "Malformed Yjs state vector." };
  }

  let pushed = false;
  if (rawUpdate !== undefined) {
    if (admission.role === "guest") {
      return { ok: false, code: "read_only", message: "Guests have read-only access." };
    }
    const incomingUpdate = decodeBase64Bytes(rawUpdate);
    if (!incomingUpdate) {
      return { ok: false, code: "invalid_request", message: "Malformed Yjs update." };
    }
    let checked: ReturnType<typeof checkAndNormalizeIncomingUpdate>;
    try {
      checked = checkAndNormalizeIncomingUpdate(liveDoc, incomingUpdate, host.maxStateBytes());
    } catch {
      return { ok: false, code: "invalid_request", message: "Malformed Yjs update." };
    }
    if (checked.invalidUpdate) {
      return { ok: false, code: "invalid_request", message: "Invalid Yjs update." };
    }
    if (!checked.allowed) {
      return {
        ok: false,
        code: "size_limit_exceeded",
        message: "Document exceeds the collaboration size limit.",
      };
    }

    if (checked.changed) {
      if (host.reserveWrite && !(await host.reserveWrite(accountId))) {
        return {
          ok: false,
          code: "write_unavailable",
          message: "Description edits cannot sync yet.",
        };
      }
      if (reapply) {
        const reviewed = Y.encodeStateAsUpdate(liveDoc);
        const digest = await collabStateDigest(reviewed);
        const current = await host.admitMember(identity, accountId);
        if (!current.allowed || host.isPurged())
          return { ok: false, code: "not_found", message: "Room not found." };
        if (current.role === "guest")
          return { ok: false, code: "read_only", message: "Guests cannot edit this body." };
        if (
          host.collabStorage.hasReappliedDraft(accountId, reapply.draftDigest) ||
          host.currentGeneration() !== clientGeneration ||
          host.getDocument() !== liveDoc ||
          digest !== reapply.expectedDigest ||
          toBase64(reviewed) !== toBase64(Y.encodeStateAsUpdate(liveDoc))
        ) {
          return {
            ok: false,
            code: "invalid_request",
            message: "The room changed. Review the draft again.",
          };
        }
      }
      const now = host.now();
      host.collabStorage.appendUpdate({
        ...(reapply && { reapply }),
        update: checked.normalizedUpdate,
        actorAccountId: accountId,
        ...(admission.displayName !== undefined && { actorName: admission.displayName }),
        now,
        schemaVersion: COLLAB_SCHEMA_VERSION,
      });
      Y.applyUpdate(liveDoc, checked.normalizedUpdate, "offline-sync");
      void host.scheduleAlarm(now);
    }
    pushed = true;

    // If blockId deduplication appended a fixup update, ship it back so the client converges immediately.
    if (checked.normalizedUpdate !== incomingUpdate) {
      serverHasChangesForClient = true;
      serverDelta =
        serverDelta.byteLength > 2
          ? Y.mergeUpdates([serverDelta, checked.normalizedUpdate])
          : checked.normalizedUpdate;
    }
  }

  if (clientStateVector !== null && !serverHasChangesForClient) {
    return {
      ok: true,
      response: {
        kind: "up_to_date",
        changed: false,
        generation: currentGeneration,
        pushed,
      },
    };
  }

  return {
    ok: true,
    response: {
      kind: "delta",
      changed: true,
      generation: currentGeneration,
      update: toBase64(serverDelta),
      pushed,
    },
  };
}
