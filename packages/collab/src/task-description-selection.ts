import { Fragment, type Node } from "@tiptap/pm/model";
import { absolutePositionToRelativePosition, initProseMirrorDoc } from "@tiptap/y-tiptap";
import { toBase64 } from "lib0/buffer";
import * as Y from "yjs";

import { COLLAB_BLOCK_ID_ATTRIBUTE } from "./block-ids.ts";
import { COLLAB_XML_FRAGMENT_NAME } from "./schema.ts";
import type { DescriptionConversionEntry } from "./task-description-conversion-contract.ts";
import { indexYjsTextblocks, readDescriptionRangeSpans } from "./task-description-range.ts";

export interface SelectedDescriptionEntry {
  readonly source: DescriptionConversionEntry;
  readonly text: string;
  readonly listDepth: number;
}

export function descriptionBlockId(node: Node): string | undefined {
  const id: unknown = node.attrs[COLLAB_BLOCK_ID_ATTRIBUTE];
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

function isItem(node: Node): boolean {
  return node.type.name === "taskItem" || node.type.name === "listItem";
}

function selectedText(fragment: Fragment): string {
  return fragment.textBetween(0, fragment.size, "", (node) => {
    if (node.type.name === "hardBreak") return " ";
    const label: unknown = node.attrs["label"];
    return typeof label === "string" ? label : "";
  });
}

/** Captures the exact rich selection and independent source anchors before it can change. */
export function readTaskDescriptionSelection(
  doc: Node,
  from: number,
  to: number,
  yDoc?: Y.Doc,
): readonly SelectedDescriptionEntry[] {
  if (from >= to) return [];
  const entries: SelectedDescriptionEntry[] = [];
  const fragment = yDoc?.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
  const binding = fragment && initProseMirrorDoc(fragment, doc.type.schema);
  const mapping = binding?.doc.eq(doc) ? binding.mapping : undefined;
  if (yDoc && !mapping) return [];
  const yBlocks = binding && indexYjsTextblocks(binding);
  const anchor = (pos: number) =>
    fragment && mapping
      ? toBase64(
          Y.encodeRelativePosition(absolutePositionToRelativePosition(pos, fragment, mapping)),
        )
      : undefined;

  doc.nodesBetween(from, to, (block, pos, parent, index) => {
    if (!block.isTextblock) return;
    const blockId = descriptionBlockId(block);
    if (!blockId || block.type.spec.code) return false;
    const blockStart = pos + 1;
    const start = Math.max(0, from - blockStart);
    const end = Math.min(block.content.size, to - blockStart);
    if (start >= end) return false;
    const resolved = doc.resolve(blockStart);
    let listDepth = 0;
    for (let depth = 1; depth < resolved.depth; depth += 1) {
      if (isItem(resolved.node(depth))) listDepth += 1;
    }

    const ranges: { from: number; to: number }[] = [];
    const wholeItem =
      parent && isItem(parent) && index === 0 && start === 0 && end === block.content.size;
    const itemId = wholeItem ? descriptionBlockId(parent) : undefined;
    if (itemId) {
      ranges.push({ from: start, to: end });
    } else {
      let lineStart = start;
      block.forEach((node, offset) => {
        if (node.type.name !== "hardBreak" || offset < start || offset >= end) return;
        if (lineStart < offset) ranges.push({ from: lineStart, to: offset });
        lineStart = offset + node.nodeSize;
      });
      if (lineStart < end) ranges.push({ from: lineStart, to: end });
    }

    for (const range of ranges) {
      const selected = block.content.cut(range.from, range.to);
      const text = selectedText(selected);
      if (!text.trim()) continue;
      const startAnchor = anchor(blockStart + range.from);
      const endAnchor = anchor(blockStart + range.to);
      const yBlock = yBlocks?.get(blockId);
      const spans = !itemId && yBlock && readDescriptionRangeSpans(yBlock, range.from, range.to);
      if (yDoc && (!startAnchor || !endAnchor || (!itemId && (!spans || spans.length === 0))))
        continue;
      entries.push({
        source: {
          blockId,
          ...range,
          expected: JSON.stringify(selected.toJSON()),
          ...(itemId &&
            parent && {
              itemId,
              itemType: parent.type.name === "taskItem" ? "taskItem" : "listItem",
              itemChecked: parent.attrs["checked"] === true,
            }),
          ...(startAnchor && endAnchor && { startAnchor, endAnchor }),
          ...(spans && spans.length > 0 && { spans }),
        },
        text,
        listDepth: Math.max(0, listDepth - 1),
      });
    }
    return false;
  });
  return entries;
}
