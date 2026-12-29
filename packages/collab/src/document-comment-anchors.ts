import type { Node, Schema } from "@tiptap/pm/model";
import {
  absolutePositionToRelativePosition,
  initProseMirrorDoc,
  relativePositionToAbsolutePosition,
} from "@tiptap/y-tiptap";
import { fromBase64, toBase64 } from "lib0/buffer";
import * as Y from "yjs";

import { isValidBlockId } from "./block-ids.ts";
import { COLLAB_XML_FRAGMENT_NAME, getCollabProseMirrorSchema } from "./schema.ts";

interface Range {
  from: number;
  to: number;
}
export type ResolvedDocumentComment =
  | ({ state: "anchored" | "text_removed" } & Range)
  | { state: "detached" };
export interface DocumentCommentPosition {
  start: string;
  end: string;
  generation: number;
  blockId: string;
  quote: string;
  state: ResolvedDocumentComment["state"];
}

export interface DocumentCommentResolver {
  doc: Node;
  capture(from: number, to: number): DocumentCommentPosition | null;
  resolve(
    anchor: DocumentCommentPosition,
    recovered?: WeakMap<DocumentCommentPosition, DocumentCommentPosition>,
  ): ResolvedDocumentComment;
}

function owner(doc: Node, from: number): string | undefined {
  const pos = doc.resolve(from);
  const next: unknown = pos.nodeAfter?.attrs["blockId"];
  if (isValidBlockId(next)) return next;
  for (let i = pos.depth; i > 0; i--) {
    const id: unknown = pos.node(i).attrs["blockId"];
    if (isValidBlockId(id)) return id;
  }
  return undefined;
}

// Preserve a PM position for each UTF-16 code unit, including inline atoms and block boundaries.
function indexQuotes(doc: Node) {
  let text = "";
  const positions: number[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && text.length) {
      text += "\n";
      positions.push(pos);
    }
    if (!node.isText && !node.isInline) return;
    const value = node.text ?? "\uFFFC";
    for (let i = 0; i < value.length; i++) positions.push(pos + i);
    text += value;
  });
  return (block: Range, quote: string): Range | null => {
    const start = positions.findIndex((p) => p >= block.from);
    if (start < 0) return null;
    const index = text.indexOf(quote, start);
    const from = positions[index];
    const last = positions[index + quote.length - 1];
    return from !== undefined && from < block.to && last !== undefined
      ? { from, to: last + 1 }
      : null;
  };
}

/** Bind once per body state for every visible thread, without transacting on the room. */
export function createDocumentCommentResolver(
  yDoc: Y.Doc,
  generation: number,
  schema: Schema = getCollabProseMirrorSchema(),
): DocumentCommentResolver {
  const fragment = yDoc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
  const { doc, mapping } = initProseMirrorDoc(fragment, schema);
  const blocks = new Map<string, Range>();
  doc.descendants((node, pos) => {
    const id: unknown = node.attrs["blockId"];
    if (isValidBlockId(id)) blocks.set(id, { from: pos, to: pos + node.nodeSize });
  });
  let findQuote: ReturnType<typeof indexQuotes> | undefined;
  function encode(pos: number, assoc: number) {
    const raw = absolutePositionToRelativePosition(pos, fragment, mapping);
    const absolute = Y.createAbsolutePositionFromRelativePosition(raw, yDoc);
    const value = absolute
      ? Y.createRelativePositionFromTypeIndex(absolute.type, absolute.index, assoc)
      : raw;
    return toBase64(Y.encodeRelativePosition(value));
  }
  function decode(value: string) {
    try {
      const relative = Y.decodeRelativePosition(fromBase64(value));
      return relativePositionToAbsolutePosition(yDoc, fragment, relative, mapping);
    } catch {
      return null;
    }
  }
  function quoteOf(from: number, to: number) {
    return doc
      .textBetween(from, to, "\n", (node) => (node.isInline ? "\uFFFC" : ""))
      .slice(0, 500)
      .replace(/[\uD800-\uDBFF]$/, "");
  }
  return {
    doc,
    capture(from, to) {
      if (from < 0 || to > doc.content.size || from >= to) return null;
      const blockId = owner(doc, from);
      if (!blockId) return null;
      return {
        state: "anchored",
        generation,
        blockId,
        start: encode(from, 0),
        end: encode(to, -1),
        quote: quoteOf(from, to),
      };
    },
    resolve(anchor, recovered) {
      // A move or Undo can replace the Yjs items. Keep the recovered endpoints until
      // the replica delivers a new anchor so the very next edit can change the quote.
      const local = recovered?.get(anchor);
      const position = local?.generation === generation ? local : anchor;
      const block = blocks.get(anchor.blockId);
      if (position.generation === generation) {
        const from = decode(position.start);
        const to = decode(position.end);
        if (
          from !== null &&
          to !== null &&
          from >= 0 &&
          from < to &&
          to <= doc.content.size &&
          (anchor.quote ? quoteOf(from, to).length > 0 : owner(doc, from) === anchor.blockId)
        )
          return { state: "anchored", from, to };
      }
      if (!block) return { state: "detached" };
      if (!anchor.quote) return { state: "anchored", ...block };
      findQuote ??= indexQuotes(doc);
      const range = findQuote(block, anchor.quote);
      if (!range) return { state: "text_removed", ...block };
      recovered?.set(anchor, {
        ...anchor,
        generation,
        state: "anchored",
        start: encode(range.from, 0),
        end: encode(range.to, -1),
      });
      return { state: "anchored", ...range };
    },
  };
}
