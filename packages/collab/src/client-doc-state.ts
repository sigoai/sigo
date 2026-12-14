import { defaultDeleteFilter, defaultProtectedNodes, ySyncPluginKey } from "@tiptap/y-tiptap";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { LOCAL_ORIGIN, MESSAGE_SYNC } from "./client-support.ts";

// Shared Y.Doc / Awareness / UndoManager lifecycle helpers for `openCollabDocument`.

export interface CollabDocBundle {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly awareness: awarenessProtocol.Awareness;
  readonly undoManager: Y.UndoManager;
}

export function createClientAwareness(doc: Y.Doc): awarenessProtocol.Awareness {
  const awareness = new awarenessProtocol.Awareness(doc);
  clearInterval(
    (awareness as unknown as { _checkInterval?: ReturnType<typeof setInterval> })._checkInterval,
  );
  return awareness;
}

export function createClientUndoManager(
  doc: Y.Doc,
  field: string,
  extraUndoFields?: readonly string[],
): Y.UndoManager {
  const scopes = [
    doc.getXmlFragment(field),
    ...(extraUndoFields ?? []).filter((f) => f !== field).map((f) => doc.getXmlFragment(f)),
  ];
  return new Y.UndoManager(scopes, {
    trackedOrigins: new Set([LOCAL_ORIGIN, ySyncPluginKey, null]),
    deleteFilter: (item) => defaultDeleteFilter(item, defaultProtectedNodes),
    captureTransaction: (transaction) => transaction.meta.get("addToHistory") !== false,
  });
}

export function createCollabDocBundle(
  doc: Y.Doc,
  field: string,
  extraUndoFields?: readonly string[],
  previousAwareness?: awarenessProtocol.Awareness,
): CollabDocBundle {
  const awareness = createClientAwareness(doc);
  const prevState = previousAwareness?.getLocalState() ?? null;
  if (prevState !== null) {
    awareness.setLocalState({ ...prevState });
  }
  return {
    doc,
    fragment: doc.getXmlFragment(field),
    awareness,
    undoManager: createClientUndoManager(doc, field, extraUndoFields),
  };
}

export function destroyCollabDocBundle(bundle: CollabDocBundle): void {
  bundle.undoManager.destroy();
  bundle.awareness.destroy();
  bundle.doc.destroy();
}

export function encodeSyncUpdateFrame(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}
