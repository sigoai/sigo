import { parse, defaultTreeAdapter as tree, type DefaultTreeAdapterTypes } from "parse5";

import { staticExplainerDocument } from "./reader-document.ts";
import type { ExplainerThumbnailWidth } from "./search-contract.ts";

type Node = DefaultTreeAdapterTypes.ChildNode;
const STATIC_BLOCKS =
  /^(?:article|aside|blockquote|br|caption|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|td|th|tr|ul)$/;
const MAX_TEXT = 256 * 1024;

export interface RenderedExplainer {
  text: string;
  desktop: ArrayBuffer;
  phone: ArrayBuffer;
  overflow: boolean;
}

/** Receives an allowlisted document with the trusted bridge as its only executable script. */
export type ExplainerRenderer = (document: string) => Promise<RenderedExplainer>;

export function thumbnailKey(key: string, width: ExplainerThumbnailWidth): string {
  return key.replace(/\.html$/, `.${width}.png`);
}

function fallbackText(document: string): string {
  const stack: (Node | " ")[] = parse(document, {
    scriptingEnabled: false,
  }).childNodes.toReversed();
  const chunks: string[] = [];
  let length = 0;
  while (stack.length && length < MAX_TEXT) {
    const node = stack.pop();
    if (!node) break;
    if (node === " " || tree.isTextNode(node)) {
      const text = node === " " ? node : node.value.slice(0, MAX_TEXT - length);
      chunks.push(text);
      length += text.length;
    } else if (
      tree.isElementNode(node) &&
      !/^(?:head|script|template|defs|desc|title)$/.test(node.tagName)
    ) {
      if (STATIC_BLOCKS.test(node.tagName)) {
        chunks.push(" ");
        length += 1;
        stack.push(" ");
      }
      for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
        const child = node.childNodes[index];
        if (child) stack.push(child);
      }
    }
  }
  return chunks.join("").replace(/\s+/gu, " ").trim();
}

export async function prepareExplainerPreview(
  html: ArrayBuffer,
  render?: ExplainerRenderer,
): Promise<
  Omit<RenderedExplainer, "desktop" | "phone"> & {
    desktop: ArrayBuffer | undefined;
    phone: ArrayBuffer | undefined;
  }
> {
  const document = staticExplainerDocument(new TextDecoder().decode(html), 0);
  try {
    const preview = await render?.(document);
    if (preview)
      return { ...preview, text: preview.text.slice(0, MAX_TEXT).replace(/\s+/gu, " ").trim() };
  } catch {
    // Rendering quota and transient failures fall back to searchable static HTML.
  }
  return { text: fallbackText(document), overflow: false, desktop: undefined, phone: undefined };
}

export function encodeThumbnail(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let raw = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(raw);
}

export function extractExplainerText(html: string): string {
  return fallbackText(staticExplainerDocument(html, 0));
}
