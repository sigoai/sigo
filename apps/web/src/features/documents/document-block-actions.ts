import {
  COLLAB_BLOCK_ID_ATTRIBUTE,
  collectJsonBlockIds,
  createCollabBlockId,
  ensureJsonBlockIds,
  stripBlockIds,
} from "@sigo/collab/schema";
import type { Editor, JSONContent } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";

import { DOCUMENT_SLASH_ITEMS, type DocumentSlashItem } from "./document-slash-menu.tsx";

// Pure ProseMirror top-level block operations for the Document left-gutter drag handle & block menu (SIGO-796, ADR-0069).

export type DocumentTurnIntoBlockId =
  | "paragraph"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "bullet-list"
  | "ordered-list"
  | "todo"
  | "toggle"
  | "quote"
  | "callout"
  | "code";

export const DOCUMENT_TURN_INTO_IDS: readonly DocumentTurnIntoBlockId[] = [
  "paragraph",
  "heading-1",
  "heading-2",
  "heading-3",
  "bullet-list",
  "ordered-list",
  "todo",
  "toggle",
  "quote",
  "callout",
  "code",
];

const TURN_INTO_ID_SET = new Set<string>(DOCUMENT_TURN_INTO_IDS);

export const DOCUMENT_TURN_INTO_ITEMS: readonly DocumentSlashItem[] = DOCUMENT_SLASH_ITEMS.filter(
  (item) => TURN_INTO_ID_SET.has(item.id),
);

export interface TopLevelBlockTarget {
  readonly index: number;
  readonly pos: number;
  readonly endPos: number;
  readonly node: ProseMirrorNode;
  readonly blockId: string | null;
}

export interface TopLevelBlockRef {
  readonly blockId?: string | null | undefined;
  readonly pos?: number | undefined;
  readonly index?: number | undefined;
}

function readNodeBlockId(node: ProseMirrorNode): string | null {
  const raw = node.attrs[COLLAB_BLOCK_ID_ATTRIBUTE];
  return typeof raw === "string" && raw.trim().length > 0 ? raw : null;
}

export function getTopLevelBlockAtIndex(
  doc: ProseMirrorNode,
  targetIndex: number,
): TopLevelBlockTarget | null {
  if (targetIndex < 0 || targetIndex >= doc.childCount) return null;
  let found: TopLevelBlockTarget | null = null;
  doc.forEach((node, offset, index) => {
    if (index === targetIndex) {
      found = {
        index,
        pos: offset,
        endPos: offset + node.nodeSize,
        node,
        blockId: readNodeBlockId(node),
      };
    }
  });
  return found;
}

/** Resolves a top-level block by `blockId` first (surviving remote edits above), then `pos` or `index`. */
export function resolveTopLevelBlock(
  doc: ProseMirrorNode,
  ref: TopLevelBlockRef,
): TopLevelBlockTarget | null {
  if (ref.blockId) {
    let byId: TopLevelBlockTarget | null = null;
    doc.forEach((node, offset, index) => {
      if (byId === null && readNodeBlockId(node) === ref.blockId) {
        byId = {
          index,
          pos: offset,
          endPos: offset + node.nodeSize,
          node,
          blockId: readNodeBlockId(node),
        };
      }
    });
    if (byId) return byId;
  }
  if (ref.pos !== undefined) {
    let byPos: TopLevelBlockTarget | null = null;
    doc.forEach((node, offset, index) => {
      if (byPos === null && ref.pos! >= offset && ref.pos! < offset + node.nodeSize) {
        byPos = {
          index,
          pos: offset,
          endPos: offset + node.nodeSize,
          node,
          blockId: readNodeBlockId(node),
        };
      }
    });
    if (byPos) return byPos;
  }
  if (ref.index !== undefined) {
    return getTopLevelBlockAtIndex(doc, ref.index);
  }
  return null;
}

export function getBlockTurnIntoId(node: ProseMirrorNode): DocumentTurnIntoBlockId | null {
  switch (node.type.name) {
    case "paragraph":
      return "paragraph";
    case "heading": {
      const level = node.attrs["level"];
      if (level === 1) return "heading-1";
      if (level === 2) return "heading-2";
      if (level === 3) return "heading-3";
      return null;
    }
    case "bulletList":
      return "bullet-list";
    case "orderedList":
      return "ordered-list";
    case "taskList":
      return "todo";
    case "toggle":
      return "toggle";
    case "blockquote":
      return "quote";
    case "callout":
      return "callout";
    case "codeBlock":
      return "code";
    default:
      return null;
  }
}

export function canTurnBlockInto(node: ProseMirrorNode): boolean {
  return getBlockTurnIntoId(node) !== null;
}

function focusInsidePosition(editor: Editor, tr: Editor["state"]["tr"], rawPos: number): void {
  const clamped = Math.max(0, Math.min(rawPos, tr.doc.content.size));
  tr.setSelection(TextSelection.near(tr.doc.resolve(clamped))).scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
}

/** Inserts a new empty paragraph right below the target block and focuses it. */
export function insertParagraphAfterBlock(editor: Editor, ref: TopLevelBlockRef): boolean {
  if (!editor.isEditable || editor.isDestroyed) return false;
  const block = resolveTopLevelBlock(editor.state.doc, ref);
  const paragraphType = editor.state.schema.nodes["paragraph"];
  if (!block || !paragraphType) return false;

  const newParagraph = paragraphType.create({ [COLLAB_BLOCK_ID_ATTRIBUTE]: createCollabBlockId() });
  const tr = editor.state.tr.insert(block.endPos, newParagraph);
  focusInsidePosition(editor, tr, block.endPos + 1);
  return true;
}

/**
 * Moves a top-level block from `fromIndex` to insertion gap `targetIndex` (`0..childCount`) in one atomic
 * ProseMirror transaction, preserving the moved block's `blockId` and every nested `blockId`.
 */
export function moveTopLevelBlock(editor: Editor, fromIndex: number, targetIndex: number): boolean {
  if (!editor.isEditable || editor.isDestroyed) return false;
  const { doc } = editor.state;
  if (fromIndex < 0 || fromIndex >= doc.childCount) return false;
  if (targetIndex < 0 || targetIndex > doc.childCount) return false;
  if (targetIndex === fromIndex || targetIndex === fromIndex + 1) return false;

  const fromBlock = getTopLevelBlockAtIndex(doc, fromIndex);
  if (!fromBlock) return false;

  const rawInsertPos =
    targetIndex >= doc.childCount
      ? doc.content.size
      : (getTopLevelBlockAtIndex(doc, targetIndex)?.pos ?? doc.content.size);

  const tr = editor.state.tr;
  tr.delete(fromBlock.pos, fromBlock.endPos);
  const mappedInsertPos = tr.mapping.map(rawInsertPos);
  tr.insert(mappedInsertPos, fromBlock.node);
  focusInsidePosition(editor, tr, mappedInsertPos + 1);
  return true;
}

/** Clones a top-level block right below with brand-new unique `blockId`s on top-level and nested blocks. */
export function duplicateTopLevelBlock(editor: Editor, ref: TopLevelBlockRef): boolean {
  if (!editor.isEditable || editor.isDestroyed) return false;
  const block = resolveTopLevelBlock(editor.state.doc, ref);
  if (!block) return false;

  const existingIds = new Set(collectJsonBlockIds(editor.state.doc.toJSON() as JSONContent));
  const stripped = stripBlockIds(block.node.toJSON() as JSONContent);
  const withFreshIds = ensureJsonBlockIds(stripped, existingIds);
  const clonedNode = editor.state.schema.nodeFromJSON(withFreshIds);

  const tr = editor.state.tr.insert(block.endPos, clonedNode);
  focusInsidePosition(editor, tr, block.endPos + 1);
  return true;
}

/** Deletes a top-level block; if it is the sole block in the document, replaces it with a fresh empty paragraph. */
export function deleteTopLevelBlock(editor: Editor, ref: TopLevelBlockRef): boolean {
  if (!editor.isEditable || editor.isDestroyed) return false;
  const { doc } = editor.state;
  const block = resolveTopLevelBlock(doc, ref);
  if (!block) return false;

  if (doc.childCount === 1) {
    const paragraphType = editor.state.schema.nodes["paragraph"];
    if (!paragraphType) return false;
    const replacement = paragraphType.create({
      [COLLAB_BLOCK_ID_ATTRIBUTE]: createCollabBlockId(),
    });
    const tr = editor.state.tr.replaceWith(block.pos, block.endPos, replacement);
    focusInsidePosition(editor, tr, 1);
    return true;
  }

  const tr = editor.state.tr.delete(block.pos, block.endPos);
  const nextPos = Math.min(block.pos, tr.doc.content.size);
  focusInsidePosition(editor, tr, nextPos);
  return true;
}

function collectParagraphsFromNode(
  schema: Schema,
  node: ProseMirrorNode,
  out: ProseMirrorNode[],
): void {
  const paragraphType = schema.nodes["paragraph"];
  if (!paragraphType) return;

  if (node.type.name === "paragraph" || node.type.name === "heading") {
    out.push(paragraphType.create(null, node.content));
    return;
  }
  if (node.type.name === "toggleSummary") {
    if (node.content.size > 0) {
      out.push(paragraphType.create(null, node.content));
    }
    return;
  }
  if (node.type.name === "codeBlock") {
    const lines = node.textContent.split(/\r?\n/);
    for (const line of lines) {
      out.push(paragraphType.create(null, line.length > 0 ? schema.text(line) : undefined));
    }
    return;
  }
  node.forEach((child) => {
    collectParagraphsFromNode(schema, child, out);
  });
}

function extractNormalizedParagraphs(schema: Schema, node: ProseMirrorNode): ProseMirrorNode[] {
  const paragraphType = schema.nodes["paragraph"];
  if (!paragraphType) return [];
  const extracted: ProseMirrorNode[] = [];
  collectParagraphsFromNode(schema, node, extracted);
  // Drop trailing empty placeholder paragraphs created inside empty toggle bodies when non-empty content exists.
  const nonEmpty = extracted.filter((p) => p.content.size > 0);
  if (nonEmpty.length > 0) return nonEmpty;
  return [extracted[0] ?? paragraphType.create()];
}

function withPreservedBlockId(node: ProseMirrorNode, blockId: string | null): ProseMirrorNode {
  if (!blockId) return node;
  if (!(COLLAB_BLOCK_ID_ATTRIBUTE in node.type.spec.attrs!)) return node;
  return node.type.create(
    { ...node.attrs, [COLLAB_BLOCK_ID_ATTRIBUTE]: blockId },
    node.content,
    node.marks,
  );
}

function buildConvertedNodes(
  schema: Schema,
  sourceNode: ProseMirrorNode,
  targetId: DocumentTurnIntoBlockId,
): ProseMirrorNode[] | null {
  const paragraphs = extractNormalizedParagraphs(schema, sourceNode);
  const firstParagraph = paragraphs[0];
  if (!firstParagraph) return null;
  const blockId = readNodeBlockId(sourceNode);

  switch (targetId) {
    case "paragraph":
      return paragraphs.map((p, index) => (index === 0 ? withPreservedBlockId(p, blockId) : p));
    case "heading-1":
    case "heading-2":
    case "heading-3": {
      const headingType = schema.nodes["heading"];
      if (!headingType) return null;
      const level = targetId === "heading-1" ? 1 : targetId === "heading-2" ? 2 : 3;
      const heading = headingType.create(
        { level, ...(blockId && { [COLLAB_BLOCK_ID_ATTRIBUTE]: blockId }) },
        firstParagraph.content,
      );
      return [heading, ...paragraphs.slice(1)];
    }
    case "bullet-list":
    case "ordered-list": {
      const listType =
        targetId === "bullet-list" ? schema.nodes["bulletList"] : schema.nodes["orderedList"];
      const itemType = schema.nodes["listItem"];
      if (!listType || !itemType) return null;
      const items = paragraphs.map((p) => itemType.create(null, [p]));
      return [listType.create(blockId ? { [COLLAB_BLOCK_ID_ATTRIBUTE]: blockId } : null, items)];
    }
    case "todo": {
      const listType = schema.nodes["taskList"];
      const itemType = schema.nodes["taskItem"];
      if (!listType || !itemType) return null;
      const items = paragraphs.map((p) => itemType.create({ checked: false }, [p]));
      return [listType.create(blockId ? { [COLLAB_BLOCK_ID_ATTRIBUTE]: blockId } : null, items)];
    }
    case "toggle": {
      const toggleType = schema.nodes["toggle"];
      const summaryType = schema.nodes["toggleSummary"];
      const paragraphType = schema.nodes["paragraph"];
      if (!toggleType || !summaryType || !paragraphType) return null;
      const summary = summaryType.create(null, firstParagraph.content);
      const body = paragraphs.length > 1 ? paragraphs.slice(1) : [paragraphType.create()];
      return [
        toggleType.create(blockId ? { [COLLAB_BLOCK_ID_ATTRIBUTE]: blockId } : null, [
          summary,
          ...body,
        ]),
      ];
    }
    case "quote": {
      const quoteType = schema.nodes["blockquote"];
      if (!quoteType) return null;
      return [
        quoteType.create(blockId ? { [COLLAB_BLOCK_ID_ATTRIBUTE]: blockId } : null, paragraphs),
      ];
    }
    case "callout": {
      const calloutType = schema.nodes["callout"];
      if (!calloutType) return null;
      return [
        calloutType.create(
          { variant: "NOTE", ...(blockId && { [COLLAB_BLOCK_ID_ATTRIBUTE]: blockId }) },
          paragraphs,
        ),
      ];
    }
    case "code": {
      const codeType = schema.nodes["codeBlock"];
      if (!codeType) return null;
      const text = paragraphs.map((p) => p.textContent).join("\n");
      return [
        codeType.create(
          { language: null, ...(blockId && { [COLLAB_BLOCK_ID_ATTRIBUTE]: blockId }) },
          text.length > 0 ? schema.text(text) : undefined,
        ),
      ];
    }
  }
}

/** Converts a top-level block into any target block type in the full block set without losing text. */
export function turnTopLevelBlockInto(
  editor: Editor,
  ref: TopLevelBlockRef,
  targetId: DocumentTurnIntoBlockId,
): boolean {
  if (!editor.isEditable || editor.isDestroyed) return false;
  const block = resolveTopLevelBlock(editor.state.doc, ref);
  if (!block || !canTurnBlockInto(block.node)) return false;
  if (getBlockTurnIntoId(block.node) === targetId) return true;

  const replacement = buildConvertedNodes(editor.state.schema, block.node, targetId);
  if (!replacement || replacement.length === 0) return false;

  const tr = editor.state.tr.replaceWith(block.pos, block.endPos, Fragment.from(replacement));
  focusInsidePosition(editor, tr, block.pos + 1);
  return true;
}
