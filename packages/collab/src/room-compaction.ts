// Lossless Y.Doc flattening, live shared-doc wiring, and generation compaction for CollabRoom (ADR-0069).
import * as encoding from "lib0/encoding";
import type { Connection } from "partyserver";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { ensureYDocBlockIds } from "./block-ids.ts";
import {
  COLLAB_STALE_GENERATION_CLOSE_CODE,
  COLLAB_TITLE_XML_FRAGMENT_NAME,
  type CollabRoomMetricEvent,
} from "./generation-contract.ts";
import {
  MESSAGE_SYNC,
  readConnectionState,
  sendFrame,
  type CollabRoomIdentity,
} from "./room-support.ts";
import { COLLAB_XML_FRAGMENT_NAME, type CollabWireMessage } from "./schema.ts";
import type { CollabRoomStorage } from "./server.ts";
import { copyLiveXmlFragment } from "./yjs-xml-copy.ts";

export { copyLiveXmlFragment } from "./yjs-xml-copy.ts";

const MESSAGE_AWARENESS = 1;
const AWARENESS_IDS_KEY = "__ypsAwarenessIds";

export interface FlattenedYDocResult {
  readonly state: Uint8Array;
  readonly beforeBytes: number;
  readonly afterBytes: number;
}

export interface CollabSharedDoc extends Y.Doc {
  readonly awareness: awarenessProtocol.Awareness;
}

/** Creates a fresh `Y.Doc` with GC enabled and a detached `Awareness` instance matching `y-partyserver`. */
export function createCollabSharedDoc(): CollabSharedDoc {
  const doc = new Y.Doc({ gc: true });
  const awareness = new awarenessProtocol.Awareness(doc);
  awareness.setLocalState(null);
  clearInterval(
    (awareness as unknown as { _checkInterval?: ReturnType<typeof setInterval> })._checkInterval,
  );
  return Object.assign(doc, { awareness });
}

/**
 * Flattens all live collaborative XML fragments (`default` and optional `title`) from `sourceDoc`
 * into a brand-new `Y.Doc` without tombstones or accumulated history, preserving all `blockId`
 * attributes, marks, inline embeds, and structure. Does not mutate `sourceDoc`.
 */
export function flattenYDocState(
  sourceDoc: Y.Doc,
  options: {
    readonly field?: string | undefined;
    readonly titleField?: string | undefined;
  } = {},
): FlattenedYDocResult {
  const field = options.field ?? COLLAB_XML_FRAGMENT_NAME;
  const titleField = options.titleField ?? COLLAB_TITLE_XML_FRAGMENT_NAME;
  const beforeBytes = Y.encodeStateAsUpdate(sourceDoc).byteLength;

  const freshDoc = new Y.Doc({ gc: true });
  try {
    freshDoc.transact(() => {
      if (sourceDoc.share.has(field)) {
        const sourceBody = sourceDoc.getXmlFragment(field);
        if (sourceBody.length > 0) {
          copyLiveXmlFragment(sourceBody, freshDoc.getXmlFragment(field));
        }
      }
      if (sourceDoc.share.has(titleField)) {
        const sourceTitle = sourceDoc.getXmlFragment(titleField);
        if (sourceTitle.length > 0) {
          copyLiveXmlFragment(sourceTitle, freshDoc.getXmlFragment(titleField));
        }
      }
    });
    ensureYDocBlockIds(freshDoc, { field });
    const state = Y.encodeStateAsUpdate(freshDoc);
    return {
      state,
      beforeBytes,
      afterBytes: state.byteLength,
    };
  } finally {
    freshDoc.destroy();
  }
}

/** Resolve against the last old-generation state and synchronously bind to the new one before persistence. */
export interface CommentCompaction {
  capture(): void;
  rebind(): Promise<void>;
}

export interface RoomCompactionHost {
  getDocument(): Y.Doc;
  isPurged(): boolean;
  loadCommentPositions(identity: CollabRoomIdentity): Promise<CommentCompaction | null>;
  readonly collabStorage: CollabRoomStorage;
  resolveIdentity(): CollabRoomIdentity | null;
  currentGeneration(): number;
  maxStateBytes(): number;
  compactionThresholdBytes(): number;
  getConnections(): Iterable<Connection>;
  sendWireMessage(connection: Connection, message: CollabWireMessage): void;
  replaceLiveDocument(flattenedState: Uint8Array, nextGeneration: number): void;
  setRoomGeneration(identity: CollabRoomIdentity, generation: number): Promise<void>;
  setRoomOpenState(identity: CollabRoomIdentity, open: boolean): Promise<void>;
  reportRoomMetrics(event: CollabRoomMetricEvent): void;
}

export interface RoomCompactionResult {
  readonly compacted: boolean;
  readonly generation: number;
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly closedConnections: number;
}

/**
 * Compacts an oversized room (> compaction threshold) into a fresh flattened `Y.Doc` under the
 * next generation. Any remaining open old-generation sockets are notified (`stale_generation`) and
 * closed BEFORE SQLite commit and `Y.Doc` swap so old-clock deltas never touch the new document.
 */
export async function compactRoomGeneration(
  host: RoomCompactionHost,
  now: number,
  options?: { readonly force?: boolean | undefined },
): Promise<RoomCompactionResult> {
  const doc = host.getDocument();
  const currentGen = host.currentGeneration();
  const beforeBytes = Y.encodeStateAsUpdate(doc).byteLength;
  const threshold = host.compactionThresholdBytes();
  const pending = host.collabStorage.readPendingState();

  if (!options?.force && (!pending.compactionDirty || beforeBytes <= threshold)) {
    return {
      compacted: false,
      generation: currentGen,
      beforeBytes,
      afterBytes: beforeBytes,
      closedConnections: 0,
    };
  }

  const identity = host.resolveIdentity();
  const positions =
    identity?.entityType === "document" ? await host.loadCommentPositions(identity) : null;
  if (host.isPurged() || doc !== host.getDocument() || currentGen !== host.currentGeneration()) {
    return {
      compacted: false,
      generation: host.currentGeneration(),
      beforeBytes,
      afterBytes: beforeBytes,
      closedConnections: 0,
    };
  }

  // Edits may arrive during the read. Capture against the final body and do not
  // yield between reading the ranges and encoding them on the replacement.
  positions?.capture();
  const flattened = flattenYDocState(doc);
  if (!options?.force && flattened.afterBytes >= flattened.beforeBytes) {
    // Already flat (genuinely large live body): mark clean so alarms do not loop needlessly.
    host.collabStorage.markCompactionClean(flattened.beforeBytes);
    return {
      compacted: false,
      generation: currentGen,
      beforeBytes: flattened.beforeBytes,
      afterBytes: flattened.beforeBytes,
      closedConnections: 0,
    };
  }

  const nextGeneration = currentGen + 1;

  // CRITICAL: notify and close every open old-generation socket BEFORE mutating/swapping Y.Doc.
  let closedConnections = 0;
  for (const conn of host.getConnections()) {
    try {
      conn.setState((prev: unknown) => ({
        ...(typeof prev === "object" && prev !== null ? prev : {}),
        staleGeneration: true,
      }));
    } catch {
      // Ignore state update errors on sockets already closing.
    }
    host.sendWireMessage(conn, {
      type: "error",
      code: "stale_generation",
      message: "Room compacted to a new generation; reconnect required.",
      generation: nextGeneration,
    });
    try {
      conn.close(COLLAB_STALE_GENERATION_CLOSE_CODE, "stale_generation");
      closedConnections += 1;
    } catch {
      // Ignore close errors on sockets already closing.
    }
  }

  // Commit flattened state + next generation atomically, then swap live Y.Doc synchronously.
  host.collabStorage.commitGenerationCompaction({
    flattenedState: flattened.state,
    nextGeneration,
    beforeBytes: flattened.beforeBytes,
    afterBytes: flattened.afterBytes,
    now,
  });
  host.replaceLiveDocument(flattened.state, nextGeneration);

  if (identity) {
    await Promise.all([positions?.rebind(), host.setRoomGeneration(identity, nextGeneration)]);
    if (closedConnections > 0) {
      let anyActiveOpen = false;
      for (const conn of host.getConnections()) {
        const state = readConnectionState(conn);
        if (conn.readyState === 1 && state?.staleGeneration !== true) {
          anyActiveOpen = true;
          break;
        }
      }
      if (!anyActiveOpen) {
        await host.setRoomOpenState(identity, false);
      }
    }
    host.reportRoomMetrics({
      event: "collab_room_compacted",
      workspaceId: identity.workspaceId,
      roomId: identity.roomId,
      entityType: identity.entityType,
      entityId: identity.entityId,
      generation: nextGeneration,
      stateBytes: flattened.afterBytes,
      maxStateBytes: host.maxStateBytes(),
      beforeBytes: flattened.beforeBytes,
      afterBytes: flattened.afterBytes,
      fromGeneration: currentGen,
      toGeneration: nextGeneration,
      closedConnections,
    });
  }

  return {
    compacted: true,
    generation: nextGeneration,
    beforeBytes: flattened.beforeBytes,
    afterBytes: flattened.afterBytes,
    closedConnections,
  };
}

function readAwarenessIds(conn: Connection): number[] {
  try {
    const raw = (conn.state as Record<string, unknown> | null)?.[AWARENESS_IDS_KEY];
    return Array.isArray(raw) ? raw.filter((v): v is number => typeof v === "number") : [];
  } catch {
    return [];
  }
}

function writeAwarenessIds(conn: Connection, ids: number[]): void {
  try {
    conn.setState((prev: unknown) => ({
      ...(typeof prev === "object" && prev !== null ? prev : {}),
      [AWARENESS_IDS_KEY]: ids,
    }));
  } catch {
    // Ignore attachment update errors on closing sockets.
  }
}

/**
 * Attaches Yjs broadcast, awareness tracking, and debounced `onSave()` listeners to a freshly
 * swapped `CollabSharedDoc`, matching `y-partyserver`'s `onStart()` contract.
 */
export function bindSharedDocListeners(
  doc: CollabSharedDoc,
  hooks: {
    getConnections(): Iterable<Connection>;
    onSave(): Promise<void>;
    debounceWaitMs: number;
    debounceMaxWaitMs: number;
  },
): () => void {
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let maxWaitTimer: ReturnType<typeof setTimeout> | undefined;

  const triggerSave = () => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    if (maxWaitTimer !== undefined) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = undefined;
    }
    void hooks.onSave().catch((err: unknown) => {
      console.error("failed to persist:", err);
    });
  };

  const scheduleSave = () => {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(triggerSave, hooks.debounceWaitMs);
    if (maxWaitTimer === undefined) {
      maxWaitTimer = setTimeout(triggerSave, hooks.debounceMaxWaitMs);
    }
  };

  const onUpdate = (update: Uint8Array) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const message = encoding.toUint8Array(encoder);
    for (const conn of hooks.getConnections()) {
      sendFrame(conn, message);
    }
    scheduleSave();
  };

  const onAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    conn: Connection | null,
  ) => {
    if (conn !== null) {
      const currentIds = new Set(readAwarenessIds(conn));
      for (const clientID of changes.added) currentIds.add(clientID);
      for (const clientID of changes.removed) currentIds.delete(clientID);
      writeAwarenessIds(conn, [...currentIds]);
      return;
    }
    const changedClients = changes.added.concat(changes.updated, changes.removed);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(doc.awareness, changedClients),
    );
    const payload = encoding.toUint8Array(encoder);
    for (const c of hooks.getConnections()) {
      sendFrame(c, payload);
    }
  };

  doc.on("update", onUpdate);
  doc.awareness.on("update", onAwarenessUpdate);

  return () => {
    doc.off("update", onUpdate);
    doc.awareness.off("update", onAwarenessUpdate);
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    if (maxWaitTimer !== undefined) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = undefined;
    }
  };
}
