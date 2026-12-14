import type { JSONContent } from "@tiptap/core";

import { COLLAB_BLOCK_ID_ATTRIBUTE, isValidBlockId } from "./block-ids.ts";

// Pure Bot-facing Markdown serializer that annotates each top-level block with
// `<!-- block:<blockId> -->` so Bots can address blocks stably (ADR-0069).

/**
 * Formats a ProseMirror JSON document as Bot-facing GFM Markdown, prepending
 * `<!-- block:<blockId> -->` before each top-level block that carries a valid `blockId`.
 */
export function formatDocAsBotMarkdown(
  doc: JSONContent,
  serializeBlock: (block: JSONContent) => string,
): string {
  const blocks = doc.content;
  if (!blocks || blocks.length === 0) return "";
  if (
    blocks.length === 1 &&
    blocks[0]?.type === "paragraph" &&
    (!blocks[0].content || blocks[0].content.length === 0)
  ) {
    return "";
  }

  const parts: string[] = [];
  for (const block of blocks) {
    const markdown = serializeBlock(block).trim();
    if (markdown.length === 0) continue;
    const blockId = block.attrs?.[COLLAB_BLOCK_ID_ATTRIBUTE];
    if (isValidBlockId(blockId)) {
      parts.push(`<!-- block:${blockId} -->\n${markdown}`);
    } else {
      parts.push(markdown);
    }
  }
  return parts.join("\n\n");
}
