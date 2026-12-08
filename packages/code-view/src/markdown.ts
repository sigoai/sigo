import type { Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

export type MarkdownRoot = Root;

export type MarkdownLinkTarget =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly hash?: string | undefined;
    }
  | {
      readonly kind: "anchor";
      readonly hash: string;
    }
  | {
      readonly kind: "external";
      readonly href: string;
    }
  | {
      readonly kind: "unsafe";
    };

const MARKDOWN_EXT_RE = /\.(?:md|markdown|mdown|mkd)$/i;
const EXTERNAL_SCHEME_RE = /^https?:\/\//i;
const ANY_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

const markdownParser = unified().use(remarkParse).use(remarkGfm);

/** Return whether a file path is a Markdown document eligible for Preview | Source rendering. */
export function isMarkdownPath(path: string): boolean {
  const slash = path.lastIndexOf("/");
  const base = slash >= 0 ? path.slice(slash + 1) : path;
  return MARKDOWN_EXT_RE.test(base);
}

/**
 * Parse Markdown (CommonMark + GFM) into a shared `mdast` syntax tree (ADR-0039).
 * Shared across Web, Desktop, and Mobile; renderers convert mdast to platform elements
 * without ever rendering raw HTML.
 */
export function parseMarkdownToMdast(source: string): MarkdownRoot {
  return markdownParser.parse(source);
}

/**
 * Resolve a Markdown link `href` relative to `currentFilePath` inside a repository root.
 * - Relative paths stay strictly inside the root (`..` escaping above root returns `unsafe`).
 * - `#anchor` returns an in-document anchor target.
 * - `http://` and `https://` return external targets.
 * - All other schemes (`javascript:`, `data:`, `vbscript:`, `file:`, absolute paths) return `unsafe`.
 */
export function resolveMarkdownLinkTarget(
  currentFilePath: string,
  href: string,
): MarkdownLinkTarget {
  const trimmed = href.trim();
  if (trimmed.length === 0) return { kind: "unsafe" };

  if (trimmed.startsWith("#")) {
    const hash = trimmed.slice(1).trim();
    return hash.length > 0 ? { kind: "anchor", hash } : { kind: "unsafe" };
  }

  if (EXTERNAL_SCHEME_RE.test(trimmed)) {
    return { kind: "external", href: trimmed };
  }

  if (ANY_SCHEME_RE.test(trimmed) || trimmed.startsWith("//") || trimmed.startsWith("/")) {
    return { kind: "unsafe" };
  }

  const hashIndex = trimmed.indexOf("#");
  const rawPathPart = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const rawHash = hashIndex >= 0 ? trimmed.slice(hashIndex + 1).trim() : "";
  const queryIndex = rawPathPart.indexOf("?");
  const cleanPathPart = queryIndex >= 0 ? rawPathPart.slice(0, queryIndex) : rawPathPart;

  if (cleanPathPart.length === 0) {
    return rawHash.length > 0 ? { kind: "anchor", hash: rawHash } : { kind: "unsafe" };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(cleanPathPart);
  } catch {
    return { kind: "unsafe" };
  }

  if (decoded.includes("\0") || decoded.includes("\\")) {
    return { kind: "unsafe" };
  }

  const normalizedCurrent = currentFilePath.replace(/^\/+/, "");
  const slash = normalizedCurrent.lastIndexOf("/");
  const baseSegments =
    slash >= 0 ? normalizedCurrent.slice(0, slash).split("/").filter(Boolean) : [];

  const stack = [...baseSegments];
  for (const segment of decoded.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) return { kind: "unsafe" };
      stack.pop();
      continue;
    }
    stack.push(segment);
  }

  if (stack.length === 0) return { kind: "unsafe" };
  const resolved = stack.join("/");
  return rawHash.length > 0
    ? { kind: "file", path: resolved, hash: rawHash }
    : { kind: "file", path: resolved };
}

/** Deterministic slug generator for Markdown heading anchor IDs. */
export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[`*_~()[\]{}.,!?;:'"/\\]+/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}
