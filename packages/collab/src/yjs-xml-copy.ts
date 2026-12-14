// Pure lossless live Yjs XmlFragment copy helpers shared by room compaction and client generation replay.
import * as Y from "yjs";

export function cloneAttributeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(cloneAttributeValue);
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    copy[k] = cloneAttributeValue(v);
  }
  return copy;
}

export function cloneAttributes(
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

function populateXmlElement(source: Y.XmlElement, target: Y.XmlElement): void {
  const attrs = source.getAttributes();
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) {
      target.setAttribute(key, cloneAttributeValue(value) as string);
    }
  }
  copyLiveXmlChildren(source, target);
}

export function populateXmlText(
  source: Y.XmlText,
  target: Y.XmlText,
  populateElement: (source: Y.XmlElement, target: Y.XmlElement) => void = populateXmlElement,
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
  const pendingTexts: Array<{ readonly source: Y.XmlText; readonly target: Y.XmlText }> = [];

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
    } else if (op.insert instanceof Y.XmlText) {
      const embedded = new Y.XmlText();
      pendingTexts.push({ source: op.insert, target: embedded });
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
    populateElement(pair.source, pair.target);
  }
  for (const pair of pendingTexts) {
    populateXmlText(pair.source, pair.target, populateElement);
  }
}

function copyLiveXmlChildren(
  sourceParent: Y.XmlFragment | Y.XmlElement,
  targetParent: Y.XmlFragment | Y.XmlElement,
): void {
  for (const child of sourceParent.toArray()) {
    if (child instanceof Y.XmlElement) {
      const nextElement = new Y.XmlElement(child.nodeName);
      targetParent.insert(targetParent.length, [nextElement]);
      populateXmlElement(child, nextElement);
    } else if (child instanceof Y.XmlText) {
      const nextText = new Y.XmlText();
      targetParent.insert(targetParent.length, [nextText]);
      populateXmlText(child, nextText);
    }
  }
}

/** Copies the live XML tree of `sourceFragment` into `targetFragment` with zero tombstones. */
export function copyLiveXmlFragment(
  sourceFragment: Y.XmlFragment,
  targetFragment: Y.XmlFragment,
): void {
  copyLiveXmlChildren(sourceFragment, targetFragment);
}
