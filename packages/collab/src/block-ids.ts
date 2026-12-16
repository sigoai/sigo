// Stable per-block identity (`blockId`) constants and JSON/Yjs helpers (ADR-0069).
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

/** Attribute name attached to every block node in the shared collaboration schema. */
export const COLLAB_BLOCK_ID_ATTRIBUTE = "blockId" as const;

/** Shared collab body schema version (v1 = legacy without blockId; v2 = stable blockId on every block). */
export const COLLAB_SCHEMA_VERSION: number = 2;

/** All block node types in the shared collaboration schema that carry a stable `blockId`. */
export const COLLAB_BLOCK_NODE_TYPES: readonly string[] = [
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "toggle",
  "codeBlock",
  "blockquote",
  "callout",
  "horizontalRule",
  "image",
  "table",
];

const BLOCK_NODE_TYPE_SET = new Set<string>(COLLAB_BLOCK_NODE_TYPES);
const DEFAULT_XML_FRAGMENT_NAME = "default";

export function isCollabBlockNodeType(type: string | undefined): boolean {
  return type !== undefined && BLOCK_NODE_TYPE_SET.has(type);
}

export function isValidBlockId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function createCollabBlockId(): string {
  return crypto.randomUUID();
}

export function nextUniqueBlockId(
  usedIds: Set<string>,
  generate: () => string = createCollabBlockId,
): string {
  let candidate = generate();
  while (!isValidBlockId(candidate) || usedIds.has(candidate)) {
    candidate = createCollabBlockId();
  }
  usedIds.add(candidate);
  return candidate;
}

/** Returns a deep copy of a ProseMirror JSON node with all `blockId` attributes removed for content comparison. */
export function stripBlockIds(node: JSONContent): JSONContent {
  let nextAttrs: Record<string, unknown> | undefined;
  if (node.attrs) {
    const entries = Object.entries(node.attrs).filter(
      ([name]) => name !== COLLAB_BLOCK_ID_ATTRIBUTE,
    );
    if (entries.length > 0) {
      nextAttrs = Object.fromEntries(entries);
    }
  }
  const nextContent = Array.isArray(node.content) ? node.content.map(stripBlockIds) : undefined;
  return {
    ...(node.type !== undefined && { type: node.type }),
    ...(nextAttrs !== undefined && { attrs: nextAttrs }),
    ...(nextContent !== undefined && { content: nextContent }),
    ...(node.marks !== undefined && { marks: node.marks }),
    ...(node.text !== undefined && { text: node.text }),
  };
}

/** Collects all valid `blockId` values in document order from a ProseMirror JSON tree. */
export function collectJsonBlockIds(doc: JSONContent): string[] {
  const ids: string[] = [];
  const visit = (node: JSONContent): void => {
    if (isCollabBlockNodeType(node.type)) {
      const id = node.attrs?.[COLLAB_BLOCK_ID_ATTRIBUTE];
      if (isValidBlockId(id)) ids.push(id);
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) visit(child);
    }
  };
  visit(doc);
  return ids;
}

/** Ensures every block node in a ProseMirror JSON tree has a unique non-empty `blockId`. */
export function ensureJsonBlockIds(
  doc: JSONContent,
  usedIds: Set<string> = new Set(),
): JSONContent {
  const visit = (node: JSONContent): JSONContent => {
    let nextAttrs = node.attrs ? { ...node.attrs } : undefined;
    if (isCollabBlockNodeType(node.type)) {
      const existing = nextAttrs?.[COLLAB_BLOCK_ID_ATTRIBUTE];
      const resolvedId =
        isValidBlockId(existing) && !usedIds.has(existing) ? existing : nextUniqueBlockId(usedIds);
      usedIds.add(resolvedId);
      nextAttrs = { ...nextAttrs, [COLLAB_BLOCK_ID_ATTRIBUTE]: resolvedId };
    }
    const nextContent = Array.isArray(node.content) ? node.content.map(visit) : undefined;
    return {
      ...node,
      ...(nextAttrs !== undefined && { attrs: nextAttrs }),
      ...(nextContent !== undefined && { content: nextContent }),
    };
  };
  return visit(doc);
}

function collectBlockElements(parent: Y.XmlFragment | Y.XmlElement, out: Y.XmlElement[]): void {
  for (let i = 0; i < parent.length; i += 1) {
    const child = parent.get(i);
    if (child instanceof Y.XmlElement) {
      if (isCollabBlockNodeType(child.nodeName)) {
        out.push(child);
      }
      collectBlockElements(child, out);
    }
  }
}

/** Captures the current `blockId -> Y.XmlElement` ownership map before applying an incoming update. */
export function snapshotYDocBlockIdOwners(
  doc: Y.Doc,
  field: string = DEFAULT_XML_FRAGMENT_NAME,
): Map<string, Y.XmlElement> {
  const owners = new Map<string, Y.XmlElement>();
  const elements: Y.XmlElement[] = [];
  collectBlockElements(doc.getXmlFragment(field), elements);
  for (const el of elements) {
    const id = el.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE);
    if (isValidBlockId(id) && !owners.has(id)) {
      owners.set(id, el);
    }
  }
  return owners;
}

/** Collects all `blockId` values (in document order) across every block element in a `Y.Doc` fragment. */
export function collectYDocBlockIds(
  doc: Y.Doc,
  field: string = DEFAULT_XML_FRAGMENT_NAME,
): string[] {
  const elements: Y.XmlElement[] = [];
  collectBlockElements(doc.getXmlFragment(field), elements);
  const ids: string[] = [];
  for (const el of elements) {
    const id = el.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE);
    if (isValidBlockId(id)) ids.push(id);
  }
  return ids;
}

export interface EnsureYDocBlockIdsOptions {
  readonly field?: string | undefined;
  readonly preferredOwners?: ReadonlyMap<string, Y.XmlElement> | undefined;
  readonly origin?: unknown;
}

/**
 * Ensures every block `Y.XmlElement` in `doc` has a unique non-empty `blockId`, preserving existing
 * owners from `preferredOwners` on collisions. Returns the minimal Yjs update diff, or `null` if unchanged.
 */
export function ensureYDocBlockIds(
  doc: Y.Doc,
  options: EnsureYDocBlockIdsOptions = {},
): Uint8Array | null {
  const field = options.field ?? DEFAULT_XML_FRAGMENT_NAME;
  const preferredOwners = options.preferredOwners;
  const elements: Y.XmlElement[] = [];
  collectBlockElements(doc.getXmlFragment(field), elements);
  if (elements.length === 0) return null;

  // Reserve valid IDs for elements that already owned them prior to an incoming update so a
  // concurrent duplicate inserted earlier in the document never steals an existing block's identity.
  const reservedOwner = new Map<string, Y.XmlElement>();
  if (preferredOwners) {
    for (const el of elements) {
      const id = el.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE);
      if (isValidBlockId(id) && preferredOwners.get(id) === el && !reservedOwner.has(id)) {
        reservedOwner.set(id, el);
      }
    }
  }

  const usedIds = new Set<string>(reservedOwner.keys());
  const updates: Array<{ readonly element: Y.XmlElement; readonly nextId: string }> = [];

  for (const el of elements) {
    const currentId = el.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE);
    if (isValidBlockId(currentId)) {
      const owner = reservedOwner.get(currentId);
      if (owner === el) continue;
      if (owner === undefined && !usedIds.has(currentId)) {
        usedIds.add(currentId);
        continue;
      }
    }
    updates.push({ element: el, nextId: nextUniqueBlockId(usedIds) });
  }

  if (updates.length === 0) return null;

  const beforeVector = Y.encodeStateVector(doc);
  doc.transact(() => {
    for (const { element, nextId } of updates) {
      element.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, nextId);
    }
  }, options.origin);
  return Y.encodeStateAsUpdate(doc, beforeVector);
}
