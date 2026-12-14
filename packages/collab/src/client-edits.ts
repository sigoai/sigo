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
import { yDocReadTitle, yDocSetTitle } from "./title-fragment.ts";

export interface CollabEditingApi {
  getMarkdown(): string;
  getTitle(): string;
  setTitle(title: string): void;
  getBlockIds(): readonly string[];
  setMarkdown(markdown: string): void;
  appendParagraph(text: string): void;
  insertTextAtEnd(text: string): void;
  getStateByteLength(): number;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
}

/** Build the editing surface over a Yjs document fragment and its local-only undo manager. */
export function createCollabEditingApi(
  doc: Y.Doc,
  fragment: Y.XmlFragment,
  undoManager: Y.UndoManager,
  field?: string,
): CollabEditingApi {
  return {
    getMarkdown() {
      if (fragment.length === 0) return "";
      const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
      return proseMirrorJsonToMarkdown(json);
    },

    getTitle() {
      return yDocReadTitle(doc);
    },

    setTitle(title) {
      yDocSetTitle(doc, title, LOCAL_ORIGIN);
    },

    getBlockIds() {
      return collectYDocBlockIds(doc, field);
    },

    setMarkdown(markdown) {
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

    getStateByteLength() {
      return Y.encodeStateAsUpdate(doc).byteLength;
    },

    undo() {
      if (undoManager.undoStack.length === 0) return false;
      undoManager.undo();
      return true;
    },

    redo() {
      if (undoManager.redoStack.length === 0) return false;
      undoManager.redo();
      return true;
    },

    canUndo() {
      return undoManager.undoStack.length > 0;
    },

    canRedo() {
      return undoManager.redoStack.length > 0;
    },
  };
}
