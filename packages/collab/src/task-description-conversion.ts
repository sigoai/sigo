import { Fragment, type Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import {
  absolutePositionToRelativePosition,
  initProseMirrorDoc,
  relativePositionToAbsolutePosition,
  updateYFragment,
} from "@tiptap/y-tiptap";
import { fromBase64, toBase64 } from "lib0/buffer";
import * as Y from "yjs";
import { z } from "zod";

import { COLLAB_XML_FRAGMENT_NAME, getCollabProseMirrorSchema } from "./schema.ts";
import {
  descriptionConversionEntrySchema,
  type DescriptionConversionEntry,
} from "./task-description-conversion-contract.ts";
import { indexYjsTextblocks, matchesDescriptionRangeSpans } from "./task-description-range.ts";
import { descriptionBlockId } from "./task-description-selection.ts";

export interface DescriptionConversionTarget {
  readonly entry: DescriptionConversionEntry;
  readonly taskId: string;
  readonly owned: string;
  readonly anchor: string;
}

export const descriptionConversionTargetSchema: z.ZodType<DescriptionConversionTarget> = z.object({
  entry: descriptionConversionEntrySchema,
  taskId: z.string(),
  owned: z.string(),
  anchor: z.string(),
});

interface DescriptionUpdate {
  readonly update: Uint8Array;
  readonly bytes: number;
}

type Binding = ReturnType<typeof initProseMirrorDoc>;

interface Location {
  readonly node: Node;
  readonly pos: number;
  readonly item: Node | null;
  readonly itemPos: number;
}

interface Patch {
  readonly location: Location;
  readonly from: number;
  readonly to: number;
  readonly content: Node | Fragment;
  readonly converted?: boolean;
}

function indexTextblocks(doc: Node): ReadonlyMap<string, Location> {
  const indexed = new Map<string, Location>();
  doc.descendants((node, pos, parent, index) => {
    if (!node.isTextblock) return;
    const id = descriptionBlockId(node);
    if (!id) return false;
    const item =
      index === 0 && (parent?.type.name === "taskItem" || parent?.type.name === "listItem")
        ? parent
        : null;
    indexed.set(id, { node, pos, item, itemPos: pos - 1 });
    return false;
  });
  return indexed;
}

function resolveAnchor(yDoc: Y.Doc, binding: Binding, raw: string): number | null {
  try {
    const anchor = Y.decodeRelativePosition(fromBase64(raw));
    if (anchor.item && Y.getItem(yDoc.store, anchor.item).deleted) return null;
    return relativePositionToAbsolutePosition(
      yDoc,
      yDoc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME),
      anchor,
      binding.mapping,
    );
  } catch {
    return null;
  }
}

function cutJson(node: Node, from: number, to: number): string {
  return JSON.stringify(node.content.cut(from, to).toJSON());
}

function findRangeInBlock(location: Location, entry: DescriptionConversionEntry): number | null {
  // Character-for-character text projection keeps offsets in ProseMirror units for inline atoms.
  const { node } = location;
  const selected = Fragment.fromJSON(node.type.schema, JSON.parse(entry.expected));
  const needle = selected.textBetween(0, selected.size, "", "\ufffc");
  if (!needle || selected.size !== needle.length) return null;
  const haystack = node.textBetween(0, node.content.size, "", "\ufffc");
  let found: number | null = null;
  for (
    let offset = haystack.indexOf(needle);
    offset >= 0;
    offset = haystack.indexOf(needle, offset + 1)
  ) {
    if (cutJson(node, offset, offset + needle.length) !== entry.expected) continue;
    if (found !== null) return null;
    found = offset;
  }
  return found;
}

function resolveSourceRange(
  yDoc: Y.Doc,
  binding: Binding,
  location: Location,
  entry: DescriptionConversionEntry,
): { readonly from: number; readonly to: number } | null {
  const { node, item, pos } = location;
  if (entry.itemId) {
    if (
      item === null ||
      descriptionBlockId(item) !== entry.itemId ||
      item.type.name !== entry.itemType
    ) {
      return null;
    }
    if ((item.attrs["checked"] === true) !== entry.itemChecked || item.attrs["converted"] === true)
      return null;
    return cutJson(node, 0, node.content.size) === entry.expected
      ? { from: 0, to: node.content.size }
      : null;
  }

  const start = entry.startAnchor ? resolveAnchor(yDoc, binding, entry.startAnchor) : null;
  const end = entry.endAnchor ? resolveAnchor(yDoc, binding, entry.endAnchor) : null;
  if ((entry.startAnchor || entry.endAnchor) && (start === null || end === null)) return null;
  const from = start === null ? findRangeInBlock(location, entry) : start - pos - 1;
  if (from === null) return null;
  const to = end === null ? from + entry.to - entry.from : end - pos - 1;
  return from >= 0 &&
    to > from &&
    to <= node.content.size &&
    cutJson(node, from, to) === entry.expected
    ? { from, to }
    : null;
}

function mentionAt(location: Location, operationId: string, taskId: string): number | null {
  let offset: number | null = null;
  let matches = 0;
  location.node.forEach((node, pos) => {
    if (
      node.type.name === "mentionChip" &&
      node.attrs["targetId"] === taskId &&
      node.attrs["conversionId"] === operationId
    ) {
      offset = pos;
      matches += 1;
    }
  });
  return matches === 1 ? offset : null;
}

function applyPatches(yDoc: Y.Doc, binding: Binding, patches: readonly Patch[]): void {
  const transform = new Transform(binding.doc);
  let nextStart = binding.doc.content.size;
  for (const patch of patches.toSorted(
    (a, b) => b.location.pos + b.from - a.location.pos - a.from,
  )) {
    const from = patch.location.pos + 1 + patch.from;
    const to = patch.location.pos + 1 + patch.to;
    if (to > nextStart) throw new Error("Conversion ranges overlap.");
    transform.replaceWith(from, to, patch.content);
    if (patch.converted !== undefined && patch.location.item) {
      transform.setNodeMarkup(patch.location.itemPos, undefined, {
        ...patch.location.item.attrs,
        converted: patch.converted,
      });
    }
    nextStart = from;
  }
  transform.doc.check();
  updateYFragment(yDoc, yDoc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME), transform.doc, binding.meta);
}

function scratchEdit<T>(
  liveDoc: Y.Doc,
  edit: (scratch: Y.Doc, binding: Binding) => T | null,
): ({ readonly update: Uint8Array; readonly bytes: number } & T) | null {
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(liveDoc));
    const before = Y.encodeStateVector(scratch);
    const binding = initProseMirrorDoc(
      scratch.getXmlFragment(COLLAB_XML_FRAGMENT_NAME),
      getCollabProseMirrorSchema(),
    );
    const result = edit(scratch, binding);
    return (
      result && {
        ...result,
        update: Y.encodeStateAsUpdate(scratch, before),
        bytes: Y.encodeStateAsUpdate(scratch).byteLength,
      }
    );
  } catch {
    return null;
  } finally {
    scratch.destroy();
  }
}

export function buildDescriptionConversion(
  liveDoc: Y.Doc,
  entries: readonly DescriptionConversionEntry[],
  tasks: readonly { readonly id: string; readonly title: string }[],
  operationId: string,
): (DescriptionUpdate & { readonly targets: readonly DescriptionConversionTarget[] }) | null {
  return scratchEdit(liveDoc, (scratch, binding) => {
    const indexed = indexTextblocks(binding.doc);
    const mention = binding.doc.type.schema.nodes["mentionChip"];
    const yBlocks = indexYjsTextblocks(binding);
    if (!mention || entries.length !== tasks.length) return null;

    const patches: Patch[] = [];
    const owned: { entry: DescriptionConversionEntry; taskId: string; owned: string }[] = [];
    for (const [index, entry] of entries.entries()) {
      const location = indexed.get(entry.blockId);
      const task = tasks[index];
      if (!location || !task) return null;
      const range = resolveSourceRange(scratch, binding, location, entry);
      if (
        !range ||
        (entry.spans &&
          !matchesDescriptionRangeSpans(
            yBlocks.get(entry.blockId),
            location.node,
            range.from,
            range.to,
            entry.spans,
          ))
      )
        return null;
      let containsConvertedChip = false;
      location.node.content.cut(range.from, range.to).descendants((node) => {
        if (node.type === mention && typeof node.attrs["conversionId"] === "string") {
          containsConvertedChip = true;
        }
      });
      if (containsConvertedChip) return null;
      const content = mention.create({
        kind: "task",
        targetId: task.id,
        label: task.title,
        conversionId: operationId,
      });
      patches.push({
        location,
        ...range,
        content,
        ...(entry.itemType === "taskItem" && { converted: true }),
      });
      owned.push({ entry, taskId: task.id, owned: JSON.stringify(content.toJSON()) });
    }
    applyPatches(scratch, binding, patches);
    const fragment = scratch.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const updated = initProseMirrorDoc(fragment, binding.doc.type.schema);
    const current = indexTextblocks(updated.doc);
    const targets: DescriptionConversionTarget[] = [];
    for (const target of owned) {
      const block = current.get(target.entry.blockId);
      if (!block) return null;
      const offset = mentionAt(block, operationId, target.taskId);
      if (offset === null) return null;
      const relative = absolutePositionToRelativePosition(
        block.pos + 1 + offset,
        fragment,
        updated.mapping,
      );
      targets.push({ ...target, anchor: toBase64(Y.encodeRelativePosition(relative)) });
    }
    return { targets };
  });
}

export function buildDescriptionConversionUndo(
  liveDoc: Y.Doc,
  targets: readonly DescriptionConversionTarget[],
  operationId: string,
): DescriptionUpdate | null {
  return scratchEdit(liveDoc, (scratch, binding) => {
    const indexed = indexTextblocks(binding.doc);
    const patches: Patch[] = [];
    for (const { entry, taskId, owned, anchor } of targets) {
      const location = indexed.get(entry.blockId);
      if (!location) return null;
      if (
        entry.itemId &&
        (!location.item ||
          descriptionBlockId(location.item) !== entry.itemId ||
          location.item.type.name !== entry.itemType ||
          (entry.itemType === "taskItem" && location.item.attrs["converted"] !== true))
      )
        return null;
      const from = mentionAt(location, operationId, taskId);
      if (from === null || JSON.stringify(location.node.nodeAt(from)?.toJSON()) !== owned)
        return null;
      const anchored = resolveAnchor(scratch, binding, anchor);
      if (anchored !== location.pos + from + 1) return null;
      patches.push({
        location,
        from,
        to: from + 1,
        content: Fragment.fromJSON(binding.doc.type.schema, JSON.parse(entry.expected)),
        ...(entry.itemType === "taskItem" && {
          converted: false,
        }),
      });
    }
    applyPatches(scratch, binding, patches);
    return {};
  });
}
