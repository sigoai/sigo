import type { Node } from "@tiptap/pm/model";
import type { initProseMirrorDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { COLLAB_BLOCK_ID_ATTRIBUTE } from "./block-ids.ts";
import type { DescriptionConversionSpan } from "./task-description-conversion-contract.ts";

type Binding = ReturnType<typeof initProseMirrorDoc>;

export function indexYjsTextblocks(binding: Binding): ReadonlyMap<string, Y.XmlElement> {
  const result = new Map<string, Y.XmlElement>();
  for (const [type, value] of binding.mapping) {
    if (!(type instanceof Y.XmlElement) || Array.isArray(value) || !value.isTextblock) continue;
    const id: unknown = value.attrs[COLLAB_BLOCK_ID_ATTRIBUTE];
    if (typeof id === "string") result.set(id, type);
  }
  return result;
}

/** The live Yjs items give a range identity that survives shifts in ProseMirror offsets. */
export function readDescriptionRangeSpans(
  block: Y.XmlElement,
  from: number,
  to: number,
): DescriptionConversionSpan[] {
  const result: DescriptionConversionSpan[] = [];
  let offset = 0;

  function append(item: Y.Item, size: number) {
    const start = item.id.clock + Math.max(0, from - offset);
    const end = item.id.clock + Math.min(size, to - offset);
    offset += size;
    if (start >= end) return;
    const previous = result.at(-1);
    if (previous?.client === item.id.client && previous.end === start) {
      result.pop();
      result.push({ ...previous, end });
    } else {
      result.push({ client: item.id.client, start, end });
    }
  }

  for (const child of block.toArray()) {
    if (offset >= to) break;
    if (child instanceof Y.XmlText) {
      for (let item = child._start; item && offset < to; item = item.right) {
        if (!item.deleted && item.countable) append(item, item.length);
      }
    } else if (child instanceof Y.XmlElement && child._item) {
      // Textblock inline atoms each occupy one ProseMirror position.
      append(child._item, 1);
    }
  }
  return result;
}

export function matchesDescriptionRangeSpans(
  block: Y.XmlElement | undefined,
  node: Node,
  from: number,
  to: number,
  expected: readonly DescriptionConversionSpan[],
): boolean {
  if (!block || to > node.content.size) return false;
  const spans = readDescriptionRangeSpans(block, from, to);
  return (
    spans.length === expected.length &&
    spans.every((span, index) => {
      const other = expected[index];
      return other?.client === span.client && other.start === span.start && other.end === span.end;
    })
  );
}
