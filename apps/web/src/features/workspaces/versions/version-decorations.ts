import type { CollabRevisionDetail } from "@sigo/collab/schema";
import type { Node } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { versionDiff } from "./version-diff.ts";

// A preview-only heading lets the title use the same diff and positions as the body.
export function previewContent({ body, title }: Pick<CollabRevisionDetail, "body" | "title">) {
  if (title === null) return body;
  return {
    ...body,
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: title ? [{ type: "text", text: title }] : [],
      },
      ...(body.content ?? []),
    ],
  };
}

// Reduce the diff fills so both foreground tokens clear AA on a light pane.
function deletion(removed: string, block: boolean) {
  const del = document.createElement("del");
  del.textContent = removed;
  del.className = "bg-fill-diff-removed/70 text-fg-diff-removed rounded-inner px-0.5 line-through";
  if (!block) return del;
  const row = document.createElement("div");
  row.className =
    "flex gap-2.5 bg-fill-diff-removed/70 text-fg-diff-removed rounded-row px-1.5 py-0.5";
  const label = document.createElement("span");
  label.className = "ml-auto text-caption";
  label.textContent = "Removed";
  del.className = "line-through";
  row.append(del, label);
  return row;
}

function versionDecorations(previous: Node, current: Node) {
  const decorations: Decoration[] = [];
  for (const { from, to, removed, block } of versionDiff(previous, current)) {
    if (removed)
      decorations.push(
        Decoration.widget(from, () => deletion(removed, block), { side: -1, marks: [] }),
      );
    if (to === from) continue;
    decorations.push(
      block
        ? Decoration.node(from, to, {
            nodeName: "ins",
            class:
              "block relative rounded-row bg-fill-diff-added/70 text-fg-diff-added pl-1.5 pr-14 py-0.5 no-underline before:absolute before:right-1.5 before:text-caption before:content-['Added'] [&_p]:text-fg-diff-added!",
          })
        : Decoration.inline(from, to, {
            nodeName: "ins",
            class: "bg-fill-diff-added/70 text-fg-diff-added rounded-inner px-0.5 no-underline",
          }),
    );
  }
  return DecorationSet.create(current, decorations);
}

// The preview is immutable. ProseMirror also asks for decorations on
// selection changes, so compute the diff once per snapshot.
export function previewDecorations(previous: CollabRevisionDetail | undefined) {
  let cached: DecorationSet | undefined;
  return ({ doc }: { doc: Node }) => {
    if (!previous) return null;
    cached ??= versionDecorations(doc.type.schema.nodeFromJSON(previewContent(previous)), doc);
    return cached;
  };
}
