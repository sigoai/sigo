// Local rich-text editing operations for a live collab session (markdown, paragraphs, undo).
import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import {
  COLLAB_BLOCK_ID_ATTRIBUTE,
  collectYDocBlockIds,
  createCollabBlockId,
  ensureJsonBlockIds,
} from "./block-ids.ts";
import { LOCAL_ORIGIN } from "./client-support.ts";
import {
  getCollabProseMirrorSchema,
  markdownToProseMirrorJson,
  proseMirrorJsonToMarkdown,
} from "./schema.ts";
import { deriveCollabBodyStats, yDocReadTitle, yDocSetTitle } from "./title-fragment.ts";

export interface CollabEditingApi {
  getMarkdown(): string;
  getPlainText(): string;
  getTitle(): string;
  setTitle(title: string): void;
  getBlockIds(): readonly string[];
  setMarkdown(markdown: string): void;
  appendParagraph(text: string): void;
  insertTextAtEnd(text: string): void;
  updateBlockText(blockId: string, text: string): boolean;
  deleteBlock(blockId: string): boolean;
  getStateByteLength(): number;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
}

/** Build the editing surface over the session's active Yjs document fragment and undo manager. */
export function createCollabEditingApi(
  getDoc: () => Y.Doc,
  getFragment: () => Y.XmlFragment,
  getUndoManager: () => Y.UndoManager,
  field?: string,
): CollabEditingApi {
  return {
    getMarkdown() {
      const fragment = getFragment();
      if (fragment.length === 0) return "";
      const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
      return proseMirrorJsonToMarkdown(json);
    },

    getPlainText() {
      return deriveCollabBodyStats(getDoc(), "", field).plainText;
    },

    getTitle() {
      return yDocReadTitle(getDoc());
    },

    setTitle(title) {
      yDocSetTitle(getDoc(), title, LOCAL_ORIGIN);
    },

    getBlockIds() {
      return collectYDocBlockIds(getDoc(), field);
    },

    setMarkdown(markdown) {
      const doc = getDoc();
      const fragment = getFragment();
      const schema = getCollabProseMirrorSchema();
      doc.transact(() => {
        if (fragment.length > 0) {
          fragment.delete(0, fragment.length);
        }
        if (markdown.trim().length > 0) {
          prosemirrorJSONToYXmlFragment(
            schema,
            ensureJsonBlockIds(markdownToProseMirrorJson(markdown)),
            fragment,
          );
        }
      }, LOCAL_ORIGIN);
    },

    appendParagraph(text) {
      const doc = getDoc();
      const fragment = getFragment();
      doc.transact(() => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, createCollabBlockId());
        if (text.length > 0) {
          const xmlText = new Y.XmlText();
          xmlText.insert(0, text);
          paragraph.insert(0, [xmlText]);
        }
        fragment.push([paragraph]);
      }, LOCAL_ORIGIN);
    },

    insertTextAtEnd(text) {
      if (text.length === 0) return;
      const doc = getDoc();
      const fragment = getFragment();
      doc.transact(() => {
        const last = fragment.length > 0 ? fragment.get(fragment.length - 1) : null;
        if (last instanceof Y.XmlElement && last.nodeName === "paragraph") {
          const lastChild = last.length > 0 ? last.get(last.length - 1) : null;
          if (lastChild instanceof Y.XmlText) {
            lastChild.insert(lastChild.length, text);
            return;
          }
          const xmlText = new Y.XmlText();
          xmlText.insert(0, text);
          last.push([xmlText]);
          return;
        }
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, createCollabBlockId());
        const xmlText = new Y.XmlText();
        xmlText.insert(0, text);
        paragraph.insert(0, [xmlText]);
        fragment.push([paragraph]);
      }, LOCAL_ORIGIN);
    },

    updateBlockText(blockId, text) {
      const doc = getDoc();
      const fragment = getFragment();
      const children = fragment.toArray();
      const target = children.find(
        (child): child is Y.XmlElement =>
          child instanceof Y.XmlElement &&
          child.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE) === blockId,
      );
      if (!target) return false;
      doc.transact(() => {
        if (target.length > 0) target.delete(0, target.length);
        if (text.length > 0) {
          const xmlText = new Y.XmlText();
          xmlText.insert(0, text);
          target.insert(0, [xmlText]);
        }
      }, LOCAL_ORIGIN);
      return true;
    },

    deleteBlock(blockId) {
      const doc = getDoc();
      const fragment = getFragment();
      const children = fragment.toArray();
      const idx = children.findIndex(
        (child) =>
          child instanceof Y.XmlElement &&
          child.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE) === blockId,
      );
      if (idx < 0) return false;
      doc.transact(() => {
        fragment.delete(idx, 1);
      }, LOCAL_ORIGIN);
      return true;
    },

    getStateByteLength() {
      return Y.encodeStateAsUpdate(getDoc()).byteLength;
    },

    undo() {
      const undoManager = getUndoManager();
      if (undoManager.undoStack.length === 0) return false;
      undoManager.undo();
      return true;
    },

    redo() {
      const undoManager = getUndoManager();
      if (undoManager.redoStack.length === 0) return false;
      undoManager.redo();
      return true;
    },

    canUndo() {
      return getUndoManager().undoStack.length > 0;
    },

    canRedo() {
      return getUndoManager().redoStack.length > 0;
    },
  };
}
