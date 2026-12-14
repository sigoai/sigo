import type { JSONContent } from "@tiptap/core";
import {
  prosemirrorJSONToYXmlFragment,
  updateYFragment,
  yXmlFragmentToProsemirrorJSON,
} from "@tiptap/y-tiptap";
import { digest } from "lib0/hash/sha256";
import * as Y from "yjs";

import {
  COLLAB_BLOCK_ID_ATTRIBUTE,
  collectYDocBlockIds,
  ensureJsonBlockIds,
  ensureYDocBlockIds,
  isValidBlockId,
  stripBlockIds,
} from "./block-ids.ts";
import type { DocumentBlockConflict } from "./document-contract.ts";
import {
  COLLAB_XML_FRAGMENT_NAME,
  getCollabProseMirrorSchema,
  markdownToProseMirrorJson,
  proseMirrorJsonToMarkdown,
} from "./schema.ts";

export type DocumentConflictDecision = Pick<DocumentBlockConflict, "id" | "fingerprint"> & {
  readonly choice: "mine" | "theirs";
};

interface Block {
  readonly id: string;
  readonly index: number;
  readonly content: JSONContent;
  readonly markdown: string | undefined;
  readonly key: string;
}

type Edit =
  | { readonly kind: "block"; readonly original: Block; readonly content: JSONContent | undefined }
  | {
      readonly kind: "insert";
      readonly left: Block | undefined;
      readonly right: Block | undefined;
      readonly content: readonly JSONContent[];
    };

interface Splice {
  readonly index: number;
  readonly remove: boolean;
  readonly content: readonly JSONContent[];
}

const MAX_DIFF_CELLS = 4_000_000;
const encoder = new TextEncoder();

function key(value: unknown): string {
  return JSON.stringify(value, (_name, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}

function blockMarkdown(content: readonly JSONContent[]): string {
  return proseMirrorJsonToMarkdown({ type: "doc", content: [...content] });
}

function retainsAttributes(
  raw: JSONContent | undefined,
  normalized: JSONContent | undefined,
): boolean {
  if (!raw || !normalized || raw.type !== normalized.type) return false;
  const attributes = raw.attrs ?? {};
  for (const [name, value] of Object.entries(attributes)) {
    if (key(value) !== key(normalized.attrs?.[name])) return false;
  }
  return (
    (raw.content ?? []).every((child, i) => retainsAttributes(child, normalized.content?.[i])) &&
    (raw.marks ?? []).every((mark, i) => retainsAttributes(mark, normalized.marks?.[i]))
  );
}

function blockKey(content: JSONContent): string {
  return key(
    stripBlockIds(getCollabProseMirrorSchema().nodeFromJSON(content).toJSON() as JSONContent),
  );
}

/** An opaque block is excluded from the editable Markdown projection and survives every save. */
function representableMarkdown(content: JSONContent): string | undefined {
  try {
    const normalized = getCollabProseMirrorSchema().nodeFromJSON(content).toJSON() as JSONContent;
    if (!retainsAttributes(content, normalized)) return;
    const markdown = blockMarkdown([normalized]);
    if (!markdown) return;
    const roundTrip = markdownToProseMirrorJson(markdown).content;
    if (
      roundTrip?.length === 1 &&
      roundTrip[0] !== undefined &&
      key(stripBlockIds(roundTrip[0])) === key(stripBlockIds(normalized))
    ) {
      return markdown;
    }
  } catch {
    // Live collaborative nodes may contain richer structure than the Markdown editor can render.
  }
}

function resolveBlockAnchorId(fragment: Y.XmlFragment, block: JSONContent, index: number): string {
  const blockId = block.attrs?.[COLLAB_BLOCK_ID_ATTRIBUTE];
  if (isValidBlockId(blockId)) return blockId;
  const item = Y.createRelativePositionFromTypeIndex(fragment, index).item;
  if (!item) throw new Error("Invalid Document block anchor.");
  return `yjs:${String(item.client)}:${String(item.clock)}`;
}

function blocks(fragment: Y.XmlFragment): Block[] {
  const content = yXmlFragmentToProsemirrorJSON(fragment).content as JSONContent[];
  return content.map((block, index) => {
    const markdown = representableMarkdown(block);
    return {
      id: resolveBlockAnchorId(fragment, block, index),
      index,
      content: block,
      markdown,
      key: key(stripBlockIds(block)),
    };
  });
}

export function documentEditorMarkdown(doc: Y.Doc): string {
  return blocks(doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME))
    .flatMap((block) => (block.markdown === undefined ? [] : [block.markdown]))
    .join("\n\n");
}

function buildEdits(base: readonly Block[], edited: readonly JSONContent[]): Edit[] {
  const old = base.filter((block) => block.markdown !== undefined);
  const a = old.map((block) => blockKey(block.content));
  const b = edited.map(blockKey);
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (start < endA && start < endB && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const width = endB - start + 1;
  const cells = (endA - start + 1) * width;
  if (cells > MAX_DIFF_CELLS) throw new Error("This edit changes too many blocks at once.");
  const matches = new Uint32Array(cells);
  const cell = (i: number, j: number) => (i - start) * width + j - start;
  const score = (i: number, j: number) => matches[cell(i, j)] ?? 0;
  for (let i = endA - 1; i >= start; i--) {
    for (let j = endB - 1; j >= start; j--) {
      matches[cell(i, j)] =
        a[i] === b[j] ? score(i + 1, j + 1) + 1 : Math.max(score(i + 1, j), score(i, j + 1));
    }
  }

  const operations: Edit[] = [];
  let priorA = start;
  let priorB = start;
  function gap(i: number, j: number) {
    let next = priorB;
    for (const original of old.slice(priorA, i)) {
      operations.push({ kind: "block", original, content: next < j ? edited[next++] : undefined });
    }
    if (next < j) {
      operations.push({
        kind: "insert",
        left: old[i - 1],
        right: old[i],
        content: edited.slice(next, j),
      });
    }
    priorA = i + 1;
    priorB = j + 1;
  }
  let i = start;
  let j = start;
  while (i < endA && j < endB) {
    if (a[i] === b[j]) {
      gap(i, j);
      i++;
      j++;
    } else if (score(i + 1, j) >= score(i, j + 1)) {
      i++;
    } else {
      j++;
    }
  }
  gap(endA, endB);
  return operations;
}

function fingerprint(value: unknown): string {
  return Array.from(digest(encoder.encode(key(value))), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function cloneRichNodes(fragment: Y.XmlFragment): (Y.XmlElement | Y.XmlText)[] {
  return fragment.toArray().map((node) => {
    if (!(node instanceof Y.XmlElement) && !(node instanceof Y.XmlText)) {
      throw new Error("Invalid parsed Document block.");
    }
    return node.clone();
  });
}

export type DocumentBlockUpdate =
  | { readonly kind: "updated"; readonly update: Uint8Array; readonly mergedBytes: number }
  | { readonly kind: "unchanged" }
  | { readonly kind: "conflict"; readonly conflicts: DocumentBlockConflict[] };

/** Builds a checked update synchronously so the room can persist and broadcast without yielding. */
export function buildDocumentBlockUpdate(
  doc: Y.Doc,
  baseState: Uint8Array,
  markdown: string,
  decisions: readonly DocumentConflictDecision[],
): DocumentBlockUpdate {
  const baseDoc = new Y.Doc();
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(baseDoc, baseState);
    if (documentEditorMarkdown(baseDoc) === markdown.trimEnd()) return { kind: "unchanged" };
    const base = blocks(baseDoc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME));
    const edited = markdown.trim() ? (markdownToProseMirrorJson(markdown).content ?? []) : [];
    const edits = buildEdits(base, edited);
    if (!edits.length) return { kind: "unchanged" };

    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
    const fragment = scratch.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const current = blocks(fragment);
    const byId = new Map(current.map((block) => [block.id, block]));
    const resolutions = new Map(decisions.map((decision) => [decision.id, decision]));
    const pending: Splice[] = [];
    const conflicts: DocumentBlockConflict[] = [];

    edits.forEach((edit, id) => {
      const original = edit.kind === "block" ? edit.original : undefined;
      const left = edit.kind === "insert" ? edit.left : original && base[original.index - 1];
      const right = edit.kind === "insert" ? edit.right : original && base[original.index + 1];
      const liveLeft = left && byId.get(left.id);
      const liveRight = right && byId.get(right.id);
      const anchored = original && byId.get(original.id);
      const from = liveLeft ? liveLeft.index + 1 : 0;
      const to = liveRight?.index ?? current.length;
      const mine = edit.kind === "insert" ? edit.content : edit.content ? [edit.content] : [];
      // A replacement made by a live editor has a new ID. Associate it only when one node lies in the
      // original slot bounded by the unchanged neighboring blocks.
      const replacement =
        original && !anchored && to - from === 1 && (!left || liveLeft) && (!right || liveRight)
          ? current[from]
          : undefined;
      const actual = anchored ?? (replacement?.markdown !== undefined ? replacement : undefined);
      const slot = actual?.index ?? liveRight?.index ?? (liveLeft ? from : current.length);
      const vanishedAnchors = Boolean((left || right) && !liveLeft && !liveRight);
      const changed = original
        ? actual?.id !== original.id || actual.key !== original.key
        : vanishedAnchors || from > to;
      if (original && !actual && !mine.length && !vanishedAnchors) return;
      if (changed) {
        const observed = fingerprint([
          edit,
          actual?.id,
          actual?.key,
          liveLeft?.id,
          liveRight?.id,
          actual || !vanishedAnchors ? undefined : current.map((block) => [block.id, block.key]),
        ]);
        const decision = resolutions.get(id);
        if (decision?.fingerprint !== observed) {
          conflicts.push({
            id,
            fingerprint: observed,
            mine: blockMarkdown(mine),
            theirs: actual?.markdown ?? "",
          });
          return;
        }
        if (decision.choice === "theirs") return;
      }
      pending.push({ index: slot, remove: actual?.markdown !== undefined, content: mine });
    });
    if (conflicts.length) return { kind: "conflict", conflicts };
    if (!pending.length) return { kind: "unchanged" };

    const before = Y.encodeStateVector(scratch);
    const usedIds = new Set<string>(collectYDocBlockIds(scratch));
    const material = new Y.Doc();
    try {
      const staging = material.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
      scratch.transact(() => {
        for (const change of pending
          .toReversed()
          .sort((a, b) => b.index - a.index || Number(b.remove) - Number(a.remove))) {
          const existing = change.remove ? fragment.get(change.index) : undefined;
          const existingBlockId =
            existing instanceof Y.XmlElement
              ? existing.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE)
              : undefined;
          const desired = change.content.length === 1 ? change.content[0] : undefined;
          const schema = getCollabProseMirrorSchema();
          if (existing instanceof Y.XmlElement && desired && existing.nodeName === desired.type) {
            const preservedId = isValidBlockId(existingBlockId) ? existingBlockId : undefined;
            if (preservedId !== undefined) usedIds.delete(preservedId);
            const desiredWithIds = ensureJsonBlockIds(
              preservedId !== undefined
                ? {
                    ...desired,
                    attrs: { ...desired.attrs, [COLLAB_BLOCK_ID_ATTRIBUTE]: preservedId },
                  }
                : desired,
              usedIds,
            );
            updateYFragment(scratch, existing, schema.nodeFromJSON(desiredWithIds), {
              mapping: new Map(),
              isOMark: new Map(),
            });
            continue;
          }
          if (change.remove) fragment.delete(change.index);
          if (!change.content.length) continue;
          const preservedReplacementId =
            change.remove && change.content.length === 1 && isValidBlockId(existingBlockId)
              ? existingBlockId
              : undefined;
          if (preservedReplacementId !== undefined) usedIds.delete(preservedReplacementId);
          const contentWithIds = change.content.map((node, idx) =>
            ensureJsonBlockIds(
              idx === 0 && preservedReplacementId !== undefined
                ? {
                    ...node,
                    attrs: { ...node.attrs, [COLLAB_BLOCK_ID_ATTRIBUTE]: preservedReplacementId },
                  }
                : node,
              usedIds,
            ),
          );
          staging.delete(0, staging.length);
          prosemirrorJSONToYXmlFragment(
            schema,
            {
              type: "doc",
              content: contentWithIds,
            },
            staging,
          );
          fragment.insert(change.index, cloneRichNodes(staging));
        }
      });
      ensureYDocBlockIds(scratch);
    } finally {
      material.destroy();
    }
    return {
      kind: "updated",
      update: Y.encodeStateAsUpdate(scratch, before),
      mergedBytes: Y.encodeStateAsUpdate(scratch).byteLength,
    };
  } finally {
    baseDoc.destroy();
    scratch.destroy();
  }
}
