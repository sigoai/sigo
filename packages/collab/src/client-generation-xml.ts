// XML serialization, cloning, and title-fragment replay helpers for 3-way generation replay.
import * as Y from "yjs";

import {
  COLLAB_BLOCK_ID_ATTRIBUTE,
  isCollabBlockNodeType,
  isValidBlockId,
  nextUniqueBlockId,
} from "./block-ids.ts";
import { copyLiveXmlFragment } from "./yjs-xml-copy.ts";

export interface TopLevelBlock {
  readonly id: string;
  readonly index: number;
  readonly element: Y.XmlElement;
  readonly contentKey: string;
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}

function serializeXmlChild(child: unknown): unknown {
  if (child instanceof Y.XmlElement) {
    const attrs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(child.getAttributes())) {
      if (key === COLLAB_BLOCK_ID_ATTRIBUTE || value === undefined) continue;
      attrs[key] = value;
    }
    return {
      kind: "el",
      name: child.nodeName,
      attrs,
      children: child.toArray().map(serializeXmlChild),
    };
  }
  if (child instanceof Y.XmlText) {
    const delta = child.toDelta() as Array<{
      readonly insert?: unknown;
      readonly attributes?: Record<string, unknown>;
    }>;
    const serializedDelta: Array<{
      readonly insert: unknown;
      readonly attributes?: Record<string, unknown>;
    }> = [];
    for (const op of delta) {
      const insert =
        op.insert instanceof Y.XmlElement || op.insert instanceof Y.XmlText
          ? serializeXmlChild(op.insert)
          : op.insert;
      serializedDelta.push(
        op.attributes !== undefined ? { insert, attributes: op.attributes } : { insert },
      );
    }
    return { kind: "text", delta: serializedDelta };
  }
  return String(child);
}

export function fragmentContentKey(doc: Y.Doc, field: string): string {
  if (!doc.share.has(field)) return "";
  const fragment = doc.getXmlFragment(field);
  if (fragment.length === 0) return "";
  return stableJson(fragment.toArray().map(serializeXmlChild));
}

export function extractTopLevelBlocks(doc: Y.Doc, field: string): TopLevelBlock[] {
  if (!doc.share.has(field)) return [];
  const fragment = doc.getXmlFragment(field);
  const blocks: TopLevelBlock[] = [];
  const children = fragment.toArray();
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!(child instanceof Y.XmlElement)) continue;
    const rawId = child.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE);
    const id = isValidBlockId(rawId) ? rawId : `__pos_${String(i)}`;
    blocks.push({
      id,
      index: i,
      element: child,
      contentKey: stableJson(serializeXmlChild(child)),
    });
  }
  return blocks;
}

function cloneAttributeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(cloneAttributeValue);
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    copy[k] = cloneAttributeValue(v);
  }
  return copy;
}

function cloneAttributes(
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  const entries = Object.entries(raw);
  if (entries.length === 0) return undefined;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    copy[k] = cloneAttributeValue(v);
  }
  return copy;
}

function populateClonedText(
  source: Y.XmlText,
  target: Y.XmlText,
  usedIds: Set<string>,
  regenerateAllIds: boolean,
): void {
  const delta = source.toDelta() as Array<{
    readonly insert?: unknown;
    readonly attributes?: Record<string, unknown>;
  }>;
  const clonedDelta: Array<{
    readonly insert: string | Record<string, unknown>;
    readonly attributes?: Record<string, unknown>;
  }> = [];
  const pendingElements: Array<{ readonly source: Y.XmlElement; readonly target: Y.XmlElement }> =
    [];

  for (const op of delta) {
    const attrs = cloneAttributes(op.attributes);
    if (typeof op.insert === "string") {
      if (op.insert.length > 0) {
        clonedDelta.push(attrs ? { insert: op.insert, attributes: attrs } : { insert: op.insert });
      }
    } else if (op.insert instanceof Y.XmlElement) {
      const embedded = new Y.XmlElement(op.insert.nodeName);
      pendingElements.push({ source: op.insert, target: embedded });
      clonedDelta.push(
        attrs
          ? { insert: embedded as unknown as Record<string, unknown>, attributes: attrs }
          : { insert: embedded as unknown as Record<string, unknown> },
      );
    } else if (op.insert !== null && typeof op.insert === "object") {
      const clonedEmbed = cloneAttributeValue(op.insert) as Record<string, unknown>;
      clonedDelta.push(
        attrs ? { insert: clonedEmbed, attributes: attrs } : { insert: clonedEmbed },
      );
    }
  }
  if (clonedDelta.length > 0) {
    target.applyDelta(clonedDelta);
  }
  for (const pair of pendingElements) {
    populateClonedElement(pair.source, pair.target, usedIds, regenerateAllIds, undefined);
  }
}

function populateClonedElement(
  source: Y.XmlElement,
  target: Y.XmlElement,
  usedIds: Set<string>,
  regenerateAllIds: boolean,
  forcedRootBlockId: string | undefined,
): void {
  const attrs = source.getAttributes();
  for (const [key, value] of Object.entries(attrs)) {
    if (key === COLLAB_BLOCK_ID_ATTRIBUTE || value === undefined) continue;
    target.setAttribute(key, cloneAttributeValue(value) as string);
  }
  if (isCollabBlockNodeType(source.nodeName)) {
    let resolvedId: string;
    if (forcedRootBlockId !== undefined) {
      resolvedId = forcedRootBlockId;
      usedIds.add(resolvedId);
    } else {
      const existing = attrs[COLLAB_BLOCK_ID_ATTRIBUTE];
      if (!regenerateAllIds && isValidBlockId(existing) && !usedIds.has(existing)) {
        resolvedId = existing;
        usedIds.add(resolvedId);
      } else {
        resolvedId = nextUniqueBlockId(usedIds);
      }
    }
    target.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, resolvedId);
  }

  for (const child of source.toArray()) {
    if (child instanceof Y.XmlElement) {
      const nextEl = new Y.XmlElement(child.nodeName);
      target.insert(target.length, [nextEl]);
      populateClonedElement(child, nextEl, usedIds, regenerateAllIds, undefined);
    } else if (child instanceof Y.XmlText) {
      const nextText = new Y.XmlText();
      target.insert(target.length, [nextText]);
      populateClonedText(child, nextText, usedIds, regenerateAllIds);
    }
  }
}

export function insertClonedElementAt(
  fragment: Y.XmlFragment,
  index: number,
  source: Y.XmlElement,
  usedIds: Set<string>,
  options: { readonly regenerateAllIds: boolean; readonly forcedRootBlockId?: string | undefined },
): void {
  const nextEl = new Y.XmlElement(source.nodeName);
  fragment.insert(index, [nextEl]);
  populateClonedElement(
    source,
    nextEl,
    usedIds,
    options.regenerateAllIds,
    options.forcedRootBlockId,
  );
}

export function removeElementBlockIds(element: Y.XmlElement, usedIds: Set<string>): void {
  const id = element.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE);
  if (typeof id === "string") {
    usedIds.delete(id);
  }
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) {
      removeElementBlockIds(child, usedIds);
    }
  }
}

export function findBlockIndexById(fragment: Y.XmlFragment, blockId: string): number {
  const children = fragment.toArray();
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (
      child instanceof Y.XmlElement &&
      child.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE) === blockId
    ) {
      return i;
    }
  }
  return -1;
}

export function findAnchorIndexInTarget(
  targetFragment: Y.XmlFragment,
  localBlocks: readonly TopLevelBlock[],
  localIndex: number,
): number {
  for (let i = localIndex - 1; i >= 0; i -= 1) {
    const prev = localBlocks[i];
    if (!prev) continue;
    const targetIdx = findBlockIndexById(targetFragment, prev.id);
    if (targetIdx >= 0) return targetIdx + 1;
  }
  for (let i = localIndex + 1; i < localBlocks.length; i += 1) {
    const next = localBlocks[i];
    if (!next) continue;
    const targetIdx = findBlockIndexById(targetFragment, next.id);
    if (targetIdx >= 0) return targetIdx;
  }
  return targetFragment.length;
}

function readFragmentPlainText(fragment: Y.XmlFragment): string {
  const parts: string[] = [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        parts.push(String(child.toString()));
      } else if (child instanceof Y.XmlElement) {
        visit(child);
      }
    }
  };
  visit(fragment);
  return parts.join("");
}

function appendTextToTitleFragment(targetFragment: Y.XmlFragment, suffix: string): void {
  if (suffix.length === 0) return;
  const last = targetFragment.length > 0 ? targetFragment.get(targetFragment.length - 1) : null;
  if (last instanceof Y.XmlText) {
    last.insert(last.length, suffix);
    return;
  }
  if (last instanceof Y.XmlElement) {
    const lastChild = last.length > 0 ? last.get(last.length - 1) : null;
    if (lastChild instanceof Y.XmlText) {
      lastChild.insert(lastChild.length, suffix);
      return;
    }
    const text = new Y.XmlText();
    last.insert(last.length, [text]);
    text.insert(0, suffix);
    return;
  }
  const text = new Y.XmlText();
  targetFragment.insert(targetFragment.length, [text]);
  text.insert(0, suffix);
}

export function replayTitleFragment(
  baseDoc: Y.Doc,
  localDoc: Y.Doc,
  targetDoc: Y.Doc,
  titleField: string,
  origin: unknown,
): boolean {
  const baseKey = fragmentContentKey(baseDoc, titleField);
  const localKey = fragmentContentKey(localDoc, titleField);
  if (localKey === baseKey) return false;

  const targetKey = fragmentContentKey(targetDoc, titleField);
  if (targetKey === localKey) return false;

  const localFragment = localDoc.share.has(titleField) ? localDoc.getXmlFragment(titleField) : null;
  const targetFragment = targetDoc.getXmlFragment(titleField);

  targetDoc.transact(() => {
    if (targetKey === baseKey) {
      if (targetFragment.length > 0) {
        targetFragment.delete(0, targetFragment.length);
      }
      if (localFragment && localFragment.length > 0) {
        copyLiveXmlFragment(localFragment, targetFragment);
      }
      return;
    }

    // Concurrent title edits on both sides: preserve both titles without silent loss.
    const localText = localFragment ? readFragmentPlainText(localFragment).trim() : "";
    const targetText = readFragmentPlainText(targetFragment).trim();
    if (localText.length === 0 || targetText.includes(localText)) return;
    appendTextToTitleFragment(
      targetFragment,
      targetText.length > 0 ? ` / ${localText}` : localText,
    );
  }, origin);

  return true;
}
