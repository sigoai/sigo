import {
  markdownToProseMirrorJson,
  mentionDisplayText,
  normalizeCollabMentionKind,
} from "@sigo/collab/schema";
import type { JSONContent } from "@tiptap/core";

function lineOf(node: JSONContent): string {
  switch (node.type) {
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return " ";
    case "mentionChip":
      return mentionDisplayText(
        normalizeCollabMentionKind(node.attrs?.["kind"]),
        String(node.attrs?.["label"] ?? ""),
      );
    case "image":
      return String(node.attrs?.["alt"] || node.attrs?.["src"] || "");
    default:
      return (node.content ?? []).map(lineOf).join("");
  }
}

/** The first block of `node` that says something: a paragraph, a heading, or the first point of a list. */
function firstLine(node: JSONContent): string {
  const isLine = !node.content?.some(({ content }) => content !== undefined);
  if (isLine) return lineOf(node).replaceAll(/\s+/gu, " ").trim();
  for (const child of node.content ?? []) {
    const line = firstLine(child);
    if (line) return line;
  }
  return "";
}

/** How a comment starts, as one line without its formatting. */
export function commentExcerpt(markdown: string): string {
  return firstLine(markdownToProseMirrorJson(markdown));
}
