import type { SqliteStore } from "@sigo/sqlite-store";
import { parse, defaultTreeAdapter as tree, type DefaultTreeAdapterTypes } from "parse5";
import { z } from "zod";

import type { ExplainerHistoryDays } from "./contract.ts";
import { staticExplainerDocument } from "./reader-document.ts";
import type {
  ExplainerThumbnailWidth,
  ExplainerThumbnailInput,
  ExplainerThumbnail,
} from "./search-contract.ts";
import type { ExplainerResult } from "./server.ts";
import type { ExplainerContent } from "./store-publication.ts";
import { versionVisible } from "./store-retention.ts";
import { readExplainerSummary } from "./store-schema.ts";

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

export async function readExplainerThumbnail(
  sqlite: SqliteStore,
  content: ExplainerContent,
  { id, version, width }: ExplainerThumbnailInput,
  days: ExplainerHistoryDays,
  isDeleting: () => boolean,
): Promise<ExplainerResult<ExplainerThumbnail>> {
  if (isDeleting()) return { ok: false, code: "NOT_FOUND" };
  const row = sqlite.get(
    `SELECT v.object_key AS key, v.published_at AS publishedAt
     FROM explainer_versions v JOIN explainersearch_versions p USING (id, version)
     WHERE v.id = ? AND v.version = ? AND CASE ? WHEN 'phone' THEN p.phone ELSE p.desktop END = 1`,
    id,
    version,
    width,
  );
  if (!row) return { ok: false, code: "NOT_FOUND" };
  const { key, publishedAt } = z.object({ key: z.string(), publishedAt: z.number() }).parse(row);
  const visible = () => {
    const latest = readExplainerSummary(sqlite, id);
    return (
      latest &&
      latest.deletedAt == null &&
      versionVisible({ version, publishedAt }, latest.version, days, Date.now())
    );
  };
  if (!visible()) return { ok: false, code: "NOT_FOUND" };
  try {
    const bytes = await content.getThumbnail?.(thumbnailKey(key, width));
    if (bytes && !isDeleting() && visible()) {
      return { ok: true, value: { png: encodeThumbnail(bytes) } };
    }
    return { ok: false, code: "NOT_FOUND" };
  } catch {
    return { ok: false, code: "STORAGE_UNAVAILABLE" };
  }
}
