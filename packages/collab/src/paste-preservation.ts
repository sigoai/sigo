import { Extension, type AnyExtension, type JSONContent } from "@tiptap/core";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";

import { normalizeCalloutVariant } from "./callout-extension.ts";

// Paste preservation for HTML and Markdown (ADR-0069, SIGO-795):
// - Preserves supported HTML structures (headings, lists, tables, callouts, toggles, links, marks).
// - Downgrades unsupported embeds (`iframe`, `video`, `audio`, `object`, `embed`) to readable plain text.
// - Strips `<script>`, `<style>`, `<noscript>`, `<template>` so code/CSS never leaks into document text.
// - Flattens nested blocks and `colspan`/`rowspan` in pasted HTML table cells without dropping text.
// - Parses structured Markdown plain text when pasting without HTML outside code blocks.

const STRIP_NON_CONTENT_TAGS_RE = /<(script|style|noscript|template)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
const EMBED_PAIR_RE = /<(iframe|video|audio|object)(?:\s([^>]*))?>([\s\S]*?)<\/\1>/gi;
const EMBED_VOID_RE = /<(embed)(?:\s([^>]*))?\/?>/gi;
const GITHUB_ALERT_RE =
  /<div\b[^>]*class=["'][^"']*\bmarkdown-alert\b[^"']*markdown-alert-(note|tip|important|warning|caution)\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
const GITHUB_ALERT_TITLE_RE =
  /<p\b[^>]*class=["'][^"']*\bmarkdown-alert-title\b[^"']*["'][^>]*>[\s\S]*?<\/p>/gi;
const TABLE_CELL_RE = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
const SPAN_ATTR_RE = /\s+(?:colspan|rowspan)=["']?[^"'\s>]*["']?/gi;
const BLOCK_INSIDE_CELL_RE =
  /<\/?(?:div|p|ul|ol|li|blockquote|pre|h[1-6]|table|thead|tbody|tr|section|article|header|footer|aside|details|summary)\b[^>]*>/gi;
const ATTR_TITLE_RE = /\b(?:title|aria-label|alt)=["']([^"']+)["']/i;
const ATTR_SRC_RE = /\b(?:src|data)=["'](https?:\/\/[^"']+)["']/i;
const ANY_TAG_RE = /<[^>]+>/g;

function escapeHtmlText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function downgradeEmbedToParagraph(attrs: string, innerHtml: string): string {
  const innerText = innerHtml.replace(ANY_TAG_RE, " ").replace(/\s+/g, " ").trim();
  const title = ATTR_TITLE_RE.exec(attrs)?.[1]?.trim() ?? "";
  const src = ATTR_SRC_RE.exec(attrs)?.[1]?.trim() ?? "";
  const pieces: string[] = [];
  if (title && !innerText.includes(title)) pieces.push(title);
  if (innerText) pieces.push(innerText);
  if (src && !innerText.includes(src) && !title.includes(src)) pieces.push(src);
  if (pieces.length === 0) return "";
  return `<p>${escapeHtmlText(pieces.join(" — "))}</p>`;
}

/**
 * Sanitizes pasted HTML so supported blocks parse cleanly, unsupported embeds degrade to plain text
 * instead of being dropped, and table cells remain unmerged and inline-only.
 */
export function sanitizePastedHtml(html: string): string {
  if (!html) return html;
  let cleaned = html.replace(STRIP_NON_CONTENT_TAGS_RE, "");

  cleaned = cleaned.replace(GITHUB_ALERT_RE, (_full, rawVariant: string, inner: string) => {
    const variant = normalizeCalloutVariant(rawVariant);
    const body = inner.replace(GITHUB_ALERT_TITLE_RE, "").trim();
    return `<div data-type="callout" data-callout-variant="${variant}">${body || "<p></p>"}</div>`;
  });

  cleaned = cleaned.replace(
    EMBED_PAIR_RE,
    (_full, _tag: string, attrs: string | undefined, inner: string) =>
      downgradeEmbedToParagraph(attrs ?? "", inner),
  );

  cleaned = cleaned.replace(EMBED_VOID_RE, (_full, _tag: string, attrs: string | undefined) =>
    downgradeEmbedToParagraph(attrs ?? "", ""),
  );

  cleaned = cleaned.replace(
    TABLE_CELL_RE,
    (_full, tag: string, rawAttrs: string, inner: string) => {
      const attrs = rawAttrs.replace(SPAN_ATTR_RE, "");
      if (BLOCK_INSIDE_CELL_RE.test(inner)) {
        BLOCK_INSIDE_CELL_RE.lastIndex = 0;
        const flattened = inner
          .replace(/<\/(?:p|li|div|h[1-6]|blockquote|pre)>/gi, " ")
          .replace(BLOCK_INSIDE_CELL_RE, "")
          .replace(/\s+/g, " ")
          .trim();
        return `<${tag}${attrs}><p>${flattened}</p></${tag}>`;
      }
      return `<${tag}${attrs}>${inner}</${tag}>`;
    },
  );

  return cleaned;
}

const MARKDOWN_BLOCK_PATTERN =
  /(?:^|\n)(?: {0,3}#{1,6}\s+\S| {0,3}[-*+]\s+(?:\[[ xX]\]\s+)?\S| {0,3}\d+\.\s+\S| {0,3}>\s*\S| {0,3}```| {0,3}(?:---|\*\*\*|___)\s*(?:\n|$)| {0,3}<details\b| {0,3}\|[^\n]+\|\s*\n {0,3}\|[\s:|-]+\|)/;
const MARKDOWN_INLINE_PATTERN =
  /(?:\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/;

/**
 * Returns true when plain text pasted without HTML contains recognizable GFM Markdown structure
 * that should be parsed through the shared Markdown schema rather than inserted as raw syntax.
 */
export function shouldParsePastedMarkdown(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  return MARKDOWN_BLOCK_PATTERN.test(trimmed) || MARKDOWN_INLINE_PATTERN.test(trimmed);
}

const collabPastePluginKey = new PluginKey("sigoCollabPastePreservation");

/**
 * Creates the Tiptap extension that preserves HTML structure, downgrades unsupported embeds to
 * plain text, and parses structured Markdown plain-text pastes outside code blocks.
 */
export function createCollabPasteExtension(
  parseMarkdown: (markdown: string) => JSONContent,
): AnyExtension {
  return Extension.create({
    name: "sigoCollabPastePreservation",

    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: collabPastePluginKey,
          props: {
            transformPastedHTML(html: string): string {
              return sanitizePastedHtml(html);
            },
            handlePaste(view, event): boolean {
              if (!view.editable) return false;
              const clipboard = event.clipboardData;
              if (!clipboard) return false;

              // Image files are handled by the Web attachment upload flow.
              if (clipboard.files && clipboard.files.length > 0) return false;

              const html = clipboard.getData("text/html");
              if (html && html.trim().length > 0) return false;

              const plain = clipboard.getData("text/plain");
              if (!plain || !shouldParsePastedMarkdown(plain)) return false;

              // Never reinterpret raw markdown pasted inside a code block.
              const { $from } = view.state.selection;
              if ($from.parent.type.name === "codeBlock") return false;

              try {
                const parsedJson = parseMarkdown(plain);
                const docNode = view.state.schema.nodeFromJSON(parsedJson);
                const children: ProseMirrorNode[] = [];
                docNode.forEach((child) => {
                  children.push(child);
                });
                if (children.length === 0) return false;

                // Single inline paragraph paste should insert inline at cursor rather than forcing block split.
                if (
                  children.length === 1 &&
                  children[0]?.type.name === "paragraph" &&
                  $from.parent.isTextblock
                ) {
                  const inlineSlice = new Slice(children[0].content, 0, 0);
                  view.dispatch(view.state.tr.replaceSelection(inlineSlice).scrollIntoView());
                  return true;
                }

                const blockSlice = new Slice(Fragment.from(children), 0, 0);
                view.dispatch(view.state.tr.replaceSelection(blockSlice).scrollIntoView());
                return true;
              } catch {
                // Fall back to default plain-text paste if parsing fails for any reason.
                return false;
              }
            },
          },
        }),
      ];
    },
  });
}
