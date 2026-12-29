import { expect, it } from "vitest";

import { revisionChanges } from "./revision-update.ts";

function body(ids: string) {
  return {
    type: "doc",
    content: Array.from(ids, (id) => ({
      type: "paragraph",
      attrs: { blockId: id.toLowerCase() },
      content: [{ type: "text", text: id }],
    })),
  };
}

it.each([
  ["abc", "Current", 0, 0, 0, false, false],
  ["ace", "Current", 1, 0, 1, false, false],
  ["dabc", "Current", 1, 0, 0, false, false],
  ["cab", "Current", 0, 0, 0, true, false],
  ["CAd", "Earlier", 1, 2, 1, true, true],
  ["abc", "Earlier", 0, 0, 0, false, true],
  ["", "Current", 0, 0, 3, false, false],
] as const)(
  "counts changes to abc when restored to %s with title %s",
  (ids, title, added, modified, deleted, moved, titleChanged) => {
    expect(
      revisionChanges({ body: body("abc"), title: "Current" }, { body: body(ids), title }),
    ).toEqual({ added, modified, deleted, moved, titleChanged });
  },
);
