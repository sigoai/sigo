import { proseMirrorJsonToMarkdown } from "@sigo/collab/schema";
import type { Node } from "@tiptap/pm/model";

/** What an editor holds, as Markdown. An empty list or quote says nothing, so it counts as no text at all. */
export function commentMarkdown(doc: Node): string {
  let says = false;
  doc.descendants((node) => {
    if (
      node.isText
        ? node.text?.trim()
        : node.type.name === "mentionChip" || node.type.name === "image"
    )
      says = true;
    return !says;
  });
  return says ? proseMirrorJsonToMarkdown(doc.toJSON()) : "";
}
