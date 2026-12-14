// Copy-on-write Yjs state helpers for collab storage, size checks, and revision restore.
import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_XML_FRAGMENT_NAME,
  getCollabProseMirrorSchema,
  markdownToProseMirrorJson,
  proseMirrorJsonToMarkdown,
} from "./schema.ts";

/** Renders the shared XmlFragment of a live `Y.Doc` to canonical markdown. */
export function yDocToMarkdown(doc: Y.Doc, field: string = COLLAB_XML_FRAGMENT_NAME): string {
  const fragment = doc.getXmlFragment(field);
  if (fragment.length === 0) return "";
  const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
  return proseMirrorJsonToMarkdown(json);
}

export interface MergedSizeCheckResult {
  readonly allowed: boolean;
  readonly mergedBytes: number;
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
        const json = markdownToProseMirrorJson(markdown);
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
