// Copy-on-write Yjs state helpers for collab storage, size checks, and revision restore.
import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import {
  COLLAB_SCHEMA_VERSION,
  ensureJsonBlockIds,
  ensureYDocBlockIds,
  snapshotYDocBlockIdOwners,
} from "./block-ids.ts";
import { hasUnsafeExplainerMentionHistory } from "./explainer-mention-updates.ts";
import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_XML_FRAGMENT_NAME,
  getCollabProseMirrorSchema,
  markdownToProseMirrorJson,
  proseMirrorJsonToMarkdown,
} from "./schema.ts";
import type { CollabRoomStorage } from "./server.ts";

/** Renders the shared XmlFragment of a live `Y.Doc` to canonical markdown. */
export function yDocToMarkdown(doc: Y.Doc, field: string = COLLAB_XML_FRAGMENT_NAME): string {
  const fragment = doc.getXmlFragment(field);
  if (fragment.length === 0) return "";
  const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
  return proseMirrorJsonToMarkdown(json);
}

/** A pending edit is durable before the Workspace receives its Markdown projection. */
export function pendingMarkdown(storage: CollabRoomStorage): string | null {
  const doc = new Y.Doc();
  try {
    const state = storage.loadIntoDoc(doc);
    return state.snapshotDirty ? yDocToMarkdown(doc) : null;
  } finally {
    doc.destroy();
  }
}

export interface MergedSizeCheckResult {
  readonly allowed: boolean;
  readonly mergedBytes: number;
}

export interface NormalizedUpdateCheckResult extends MergedSizeCheckResult {
  readonly normalizedUpdate: Uint8Array;
  readonly invalidUpdate?: true;
  readonly changed: boolean;
}

/**
 * Checks whether applying `incomingUpdate` to `doc` keeps the full encoded Yjs state within `maxBytes`
 * and guarantees every block carries a unique `blockId`, without mutating `doc`.
 */
export function checkAndNormalizeIncomingUpdate(
  doc: Y.Doc,
  incomingUpdate: Uint8Array,
  maxBytes: number = COLLAB_MAX_STATE_BYTES,
  field: string = COLLAB_XML_FRAGMENT_NAME,
): NormalizedUpdateCheckResult {
  const currentState = Y.encodeStateAsUpdate(doc);
  const scratch = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(scratch, currentState);
    const preferredOwners = snapshotYDocBlockIdOwners(scratch, field);
    if (incomingUpdate.byteLength > 0) {
      Y.applyUpdate(scratch, incomingUpdate);
    }
    // Missing parent structs prevent checking whether a payload belongs to an Explainer atom.
    if (scratch.store.pendingStructs !== null || hasUnsafeExplainerMentionHistory(scratch)) {
      return {
        allowed: false,
        changed: false,
        mergedBytes: currentState.byteLength,
        normalizedUpdate: new Uint8Array(),
        invalidUpdate: true,
      };
    }
    Y.tryGc(Y.createDeleteSetFromStructStore(scratch.store), scratch.store, scratch.gcFilter);
    ensureYDocBlockIds(scratch, { field, preferredOwners });
    const mergedState = Y.encodeStateAsUpdate(scratch);
    const mergedBytes = mergedState.byteLength;
    // Re-encode integrated structs so mismatched payloads for already known clocks never get forwarded.
    const checked = Y.encodeStateAsUpdate(scratch, Y.encodeStateVector(doc));
    return {
      allowed: mergedBytes <= maxBytes,
      mergedBytes,
      changed:
        mergedBytes !== currentState.byteLength ||
        mergedState.some((byte, index) => byte !== currentState[index]),
      normalizedUpdate:
        checked.byteLength === incomingUpdate.byteLength &&
        checked.every((byte, index) => byte === incomingUpdate[index])
          ? incomingUpdate
          : checked,
    };
  } finally {
    scratch.destroy();
  }
}

/**
 * Checks whether applying `incomingUpdate` to `doc` keeps the full encoded Yjs state within `maxBytes`,
 * without mutating `doc`.
 */
export function checkMergedUpdateSize(
  doc: Y.Doc,
  incomingUpdate: Uint8Array,
  maxBytes: number = COLLAB_MAX_STATE_BYTES,
): MergedSizeCheckResult {
  const currentState = Y.encodeStateAsUpdate(doc);
  const scratch = new Y.Doc();
  try {
    if (currentState.byteLength > 0) {
      Y.applyUpdate(scratch, currentState);
    }
    if (incomingUpdate.byteLength > 0) {
      Y.applyUpdate(scratch, incomingUpdate);
    }
    const mergedBytes = Y.encodeStateAsUpdate(scratch).byteLength;
    return {
      allowed: mergedBytes <= maxBytes,
      mergedBytes,
    };
  } finally {
    scratch.destroy();
  }
}

export interface ReplaceDocumentUpdateResult {
  readonly update: Uint8Array;
  readonly mergedBytes: number;
}

/**
 * Builds a single forward Yjs update that replaces the live document's rich-text fragment with `markdown`
 * without rewriting Yjs history, and returns the exact resulting merged byte size.
 */
export function buildReplaceDocumentUpdate(
  doc: Y.Doc,
  markdown: string,
  field: string = COLLAB_XML_FRAGMENT_NAME,
): ReplaceDocumentUpdateResult {
  const currentState = Y.encodeStateAsUpdate(doc);
  const scratch = new Y.Doc();
  try {
    if (currentState.byteLength > 0) {
      Y.applyUpdate(scratch, currentState);
    }
    const beforeVector = Y.encodeStateVector(scratch);
    const schema = getCollabProseMirrorSchema();
    scratch.transact(() => {
      const fragment = scratch.getXmlFragment(field);
      if (fragment.length > 0) {
        fragment.delete(0, fragment.length);
      }
      if (markdown.trim().length > 0) {
        const json = ensureJsonBlockIds(markdownToProseMirrorJson(markdown));
        prosemirrorJSONToYXmlFragment(schema, json, fragment);
      }
    });
    const update = Y.encodeStateAsUpdate(scratch, beforeVector);
    const mergedBytes = Y.encodeStateAsUpdate(scratch).byteLength;
    return { update, mergedBytes };
  } finally {
    scratch.destroy();
  }
}

/** Replay a recovery point without running live admission, seeding or socket callbacks. */
export function recoverDocument(
  engine: CollabRoomStorage,
  expected: { tailSeq: number; generation: number; schemaVersion: number },
): Y.Doc {
  const doc = new Y.Doc();
  const state = engine.loadIntoDoc(doc);
  if (
    !state.hasPersistedState ||
    state.latestSeq !== expected.tailSeq ||
    state.generation !== expected.generation ||
    state.schemaVersion !== expected.schemaVersion ||
    state.schemaVersion > COLLAB_SCHEMA_VERSION ||
    doc.store.pendingStructs ||
    doc.store.pendingDs ||
    Y.encodeStateAsUpdate(doc).byteLength > COLLAB_MAX_STATE_BYTES
  ) {
    doc.destroy();
    throw new Error("Incomplete recovery body");
  }
  engine.migrateSchemaIfNeeded(doc, Date.now());
  return doc;
}
