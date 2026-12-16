import type { AnyExtension } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";
import * as Y from "yjs";

import { normalizeCollabMentionKind, PRIVATE_EXPLAINER_LABEL } from "./mention-extension.ts";

// Dedicated top-level Yjs `title` fragment helpers for collaborative Document titles (ADR-0069).
// Kept separate from `default` so the ProseMirror body schema remains a single shared singleton
// across Documents, Task descriptions, and Project briefs.

/** Top-level Yjs XmlFragment name storing a Document's collaborative title (ADR-0069). */
export const COLLAB_TITLE_FRAGMENT_NAME: string = "title";

const TitleDocument = Document.extend({
  content: "paragraph",
});

/**
 * Minimal single-paragraph Tiptap schema bound to the `title` Yjs XmlFragment.
 * Never mutates the shared body schema (`createCollabExtensions()`).
 */
export function createCollabTitleExtensions(): AnyExtension[] {
  return [TitleDocument, Paragraph, Text];
}

function collectXmlPlainText(node: Y.XmlFragment | Y.XmlElement | Y.XmlText | Y.XmlHook): string {
  if (node instanceof Y.XmlText) {
    return String(node.toString());
  }
  if (node instanceof Y.XmlElement && node.nodeName === "mentionChip") {
    const kind = normalizeCollabMentionKind(node.getAttribute("kind"));
    if (kind === "explainer") return PRIVATE_EXPLAINER_LABEL;
    const rawLabel = node.getAttribute("label");
    const label = typeof rawLabel === "string" ? rawLabel.trim() : "";
    if (kind === "member") {
      return label.length === 0 ? "@Member" : label.startsWith("@") ? label : `@${label}`;
    }
    return label;
  }
  if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
    let text = "";
    for (let i = 0; i < node.length; i += 1) {
      const child = node.get(i);
      if (child instanceof Y.XmlElement && i > 0 && text.length > 0) {
        text += " ";
      }
      text += collectXmlPlainText(child);
    }
    return text;
  }
  return "";
}

/** Reads the plain-text title from a `Y.Doc`'s `title` XmlFragment, collapsing line breaks to spaces. */
export function yDocReadTitle(doc: Y.Doc, field: string = COLLAB_TITLE_FRAGMENT_NAME): string {
  const fragment = doc.getXmlFragment(field);
  if (fragment.length === 0) return "";
  return collectXmlPlainText(fragment).replace(/\r?\n+/g, " ");
}

/** Replaces the `title` XmlFragment in a single transaction under `origin`. */
export function yDocSetTitle(
  doc: Y.Doc,
  title: string,
  origin: unknown = null,
  field: string = COLLAB_TITLE_FRAGMENT_NAME,
): void {
  const sanitized = title.replace(/\r?\n+/g, " ");
  const fragment = doc.getXmlFragment(field);
  doc.transact(() => {
    if (fragment.length > 0) {
      fragment.delete(0, fragment.length);
    }
    const paragraph = new Y.XmlElement("paragraph");
    if (sanitized.length > 0) {
      const xmlText = new Y.XmlText();
      xmlText.insert(0, sanitized);
      paragraph.insert(0, [xmlText]);
    }
    fragment.insert(0, [paragraph]);
  }, origin);
}

/**
 * Seeds the `title` XmlFragment once when empty (for Documents created with an initial
 * `documents.title`, such as via CLI). Returns the encoded Yjs update, or `null` if skipped.
 */
export function yDocSeedTitle(
  doc: Y.Doc,
  title: string,
  origin: unknown = "collab-seed",
  field: string = COLLAB_TITLE_FRAGMENT_NAME,
): Uint8Array | null {
  const sanitized = title.replace(/\r?\n+/g, " ").trim();
  if (sanitized.length === 0) return null;
  const fragment = doc.getXmlFragment(field);
  if (fragment.length > 0 && yDocReadTitle(doc, field).trim().length > 0) {
    return null;
  }
  let captured: Uint8Array | null = null;
  const onUpdate = (update: Uint8Array) => {
    captured = captured ? Y.mergeUpdates([captured, update]) : update;
  };
  doc.on("update", onUpdate);
  try {
    yDocSetTitle(doc, sanitized, origin, field);
  } finally {
    doc.off("update", onUpdate);
  }
  return captured;
}

export interface CollabBodyStats {
  readonly plainText: string;
  readonly blockCount: number;
  readonly wordCount: number;
}

function collectBlockPlainText(fragment: Y.XmlFragment): {
  readonly lines: string[];
  readonly blockCount: number;
} {
  const lines: string[] = [];
  let blockCount = 0;
  for (let i = 0; i < fragment.length; i += 1) {
    const child = fragment.get(i);
    const text = collectXmlPlainText(child).trim();
    if (text.length > 0) {
      lines.push(text);
      blockCount += 1;
    } else if (child instanceof Y.XmlElement && child.nodeName !== "paragraph") {
      blockCount += 1;
    }
  }
  return { lines, blockCount };
}

/** Derives `plainText`, `blockCount`, and `wordCount` for `document_contents` on `BodySettled`. */
export function deriveCollabBodyStats(
  doc: Y.Doc,
  markdown: string,
  field: string = "default",
): CollabBodyStats {
  const fragment = doc.getXmlFragment(field);
  const { lines, blockCount } = collectBlockPlainText(fragment);
  const plainText = lines.length > 0 ? lines.join("\n") : markdown.trim();
  const trimmed = plainText.trim();
  const wordCount = trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
  return {
    plainText,
    blockCount: blockCount > 0 ? blockCount : trimmed.length > 0 ? 1 : 0,
    wordCount,
  };
}
