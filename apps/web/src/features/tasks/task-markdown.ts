import { parseCollabMentionUrl, PRIVATE_EXPLAINER_LABEL } from "@sigo/collab/schema";
// Lightweight, XSS-safe read-only Markdown block & inline parser for TaskDescriptionSection (SIGO-654).
// Replaced by collaborative Tiptap 3 + Yjs in SIGO-655 while keeping the same semantic output.

export type MarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | {
      readonly kind: "checklist";
      readonly items: readonly { readonly checked: boolean; readonly text: string }[];
    }
  | { readonly kind: "unordered-list"; readonly items: readonly string[] }
  | { readonly kind: "ordered-list"; readonly items: readonly string[] }
  | { readonly kind: "blockquote"; readonly text: string }
  | { readonly kind: "code"; readonly language: string; readonly code: string }
  | { readonly kind: "image"; readonly alt: string; readonly src: string };

export type InlineMarkdownToken =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong"; readonly text: string }
  | { readonly kind: "em"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly label: string; readonly href: string };

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const CHECKLIST_RE = /^[-*]\s+\[([ xX])\]\s*(.*)$/;
const UNORDERED_RE = /^[-*]\s+(.+)$/;
const ORDERED_RE = /^\d+\.\s+(.+)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const FENCE_RE = /^```([A-Za-z0-9_-]*)\s*$/;
const IMAGE_LINE_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;

function isSafeLinkHref(rawHref: string): boolean {
  try {
    const parsed = new URL(rawHref);
    return (
      parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

function pushTextToken(tokens: InlineMarkdownToken[], text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === "text") {
    tokens[tokens.length - 1] = { kind: "text", text: `${last.text}${text}` };
    return;
  }
  tokens.push({ kind: "text", text });
}

const INLINE_TOKEN_RE =
  /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;

/** Parses inline markdown spans (`code`, **bold**, *italic*, [label](url)) safely into typed tokens. */
export function parseInlineMarkdown(input: string): readonly InlineMarkdownToken[] {
  const tokens: InlineMarkdownToken[] = [];
  let cursor = 0;
  INLINE_TOKEN_RE.lastIndex = 0;

  let match = INLINE_TOKEN_RE.exec(input);
  while (match !== null) {
    if (match.index > cursor) {
      pushTextToken(tokens, input.slice(cursor, match.index));
    }
    const codeText = match[1];
    const strongText = match[2];
    const emText = match[3];
    const linkLabel = match[4];
    const linkHref = match[5];

    if (codeText !== undefined) {
      tokens.push({ kind: "code", text: codeText });
    } else if (strongText !== undefined) {
      tokens.push({ kind: "strong", text: strongText });
    } else if (emText !== undefined) {
      tokens.push({ kind: "em", text: emText });
    } else if (linkLabel !== undefined && linkHref !== undefined) {
      if (parseCollabMentionUrl(linkHref)?.kind === "explainer") {
        tokens.push({ kind: "link", label: PRIVATE_EXPLAINER_LABEL, href: linkHref });
      } else if (isSafeLinkHref(linkHref)) {
        tokens.push({ kind: "link", label: linkLabel, href: linkHref });
      } else {
        pushTextToken(tokens, linkLabel);
      }
    }
    cursor = match.index + match[0].length;
    match = INLINE_TOKEN_RE.exec(input);
  }

  if (cursor < input.length) {
    pushTextToken(tokens, input.slice(cursor));
  }
  return tokens;
}

/** Parses task description markdown into structured display blocks without HTML injection. */
export function parseMarkdownBlocks(markdown: string): readonly MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    const fenceMatch = FENCE_RE.exec(trimmed);
    if (fenceMatch) {
      const language = fenceMatch[1] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: "code", language, code: codeLines.join("\n") });
      continue;
    }

    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      const hashes = headingMatch[1] ?? "#";
      const level = Math.min(3, Math.max(1, hashes.length)) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, text: (headingMatch[2] ?? "").trim() });
      i += 1;
      continue;
    }

    const imageMatch = IMAGE_LINE_RE.exec(trimmed);
    if (imageMatch) {
      blocks.push({
        kind: "image",
        alt: imageMatch[1] ?? "",
        src: imageMatch[2] ?? "",
      });
      i += 1;
      continue;
    }

    if (CHECKLIST_RE.test(trimmed)) {
      const items: { readonly checked: boolean; readonly text: string }[] = [];
      while (i < lines.length) {
        const m = CHECKLIST_RE.exec((lines[i] ?? "").trim());
        if (!m) break;
        items.push({ checked: (m[1] ?? "").toLowerCase() === "x", text: (m[2] ?? "").trim() });
        i += 1;
      }
      blocks.push({ kind: "checklist", items });
      continue;
    }

    if (UNORDERED_RE.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const lineTrimmed = (lines[i] ?? "").trim();
        if (CHECKLIST_RE.test(lineTrimmed)) break;
        const m = UNORDERED_RE.exec(lineTrimmed);
        if (!m) break;
        items.push((m[1] ?? "").trim());
        i += 1;
      }
      blocks.push({ kind: "unordered-list", items });
      continue;
    }

    if (ORDERED_RE.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = ORDERED_RE.exec((lines[i] ?? "").trim());
        if (!m) break;
        items.push((m[1] ?? "").trim());
        i += 1;
      }
      blocks.push({ kind: "ordered-list", items });
      continue;
    }

    if (BLOCKQUOTE_RE.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const m = BLOCKQUOTE_RE.exec((lines[i] ?? "").trim());
        if (!m) break;
        quoteLines.push((m[1] ?? "").trim());
        i += 1;
      }
      blocks.push({ kind: "blockquote", text: quoteLines.join(" ") });
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const cur = (lines[i] ?? "").trim();
      if (
        cur.length === 0 ||
        FENCE_RE.test(cur) ||
        HEADING_RE.test(cur) ||
        CHECKLIST_RE.test(cur) ||
        UNORDERED_RE.test(cur) ||
        ORDERED_RE.test(cur) ||
        BLOCKQUOTE_RE.test(cur) ||
        IMAGE_LINE_RE.test(cur)
      ) {
        break;
      }
      paragraphLines.push(cur);
      i += 1;
    }
    blocks.push({ kind: "paragraph", text: paragraphLines.join(" ") });
  }

  return blocks;
}
