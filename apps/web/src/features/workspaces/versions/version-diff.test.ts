import { getCollabProseMirrorSchema } from "@sigo/collab/schema";
import type { JSONContent } from "@tiptap/core";
import { expect, it } from "vitest";

import { versionDiff } from "./version-diff.ts";

const schema = getCollabProseMirrorSchema();
function paragraph(blockId: string, text: string) {
  return { type: "paragraph", attrs: { blockId }, content: [{ type: "text", text }] };
}
it("shows a replacement at its original position", () => {
  const doc = (text: string) =>
    schema.nodeFromJSON({ type: "doc", content: [paragraph("a", text)] });
  expect(versionDiff(doc("Go left."), doc("Go right."))).toEqual([
    { from: 4, to: 9, removed: "left", block: false },
  ]);
});

it.each([
  ["abc", "bca", []],
  ["abc", "ac", [{ from: 3, to: 3, removed: "b", block: true }]],
  ["ac", "abc", [{ from: 3, to: 6, removed: "", block: true }]],
  ["abc", "abC", [{ from: 7, to: 8, removed: "c", block: false }]],
  [
    "ab",
    "",
    [
      { from: 0, to: 0, removed: "a", block: true },
      { from: 0, to: 0, removed: "b", block: true },
    ],
  ],
] as const)("compares blocks from %s to %s by identity", (before, after, changes) => {
  const doc = (text: string) =>
    schema.nodeFromJSON({
      type: "doc",
      content: Array.from(text, (c) => paragraph(c.toLowerCase(), c)),
    });
  expect(versionDiff(doc(before), doc(after))).toEqual(changes);
});
it.each([
  { path: ["table", "tableRow", "tableCell"], from: 7 },
  { path: ["bulletList", "listItem"], from: 6 },
  { path: ["callout"], from: 5 },
  { path: ["toggle"], from: 7 },
  { path: ["codeBlock"], from: 4 },
])("positions edits inside $path", ({ path, from }) => {
  function doc(text: string) {
    const nested = path.reduceRight<JSONContent>(
      (node, type) => ({
        type,
        attrs: { blockId: type },
        content:
          type === "codeBlock"
            ? [{ type: "text", text }]
            : type === "toggle"
              ? [{ type: "toggleSummary" }, node]
              : [node],
      }),
      paragraph("a", text),
    );
    const value = schema.nodeFromJSON({ type: "doc", content: [paragraph("b", "B"), nested] });
    value.check();
    return value;
  }
  expect(versionDiff(doc("A"), doc("B"))).toEqual([
    { from, to: from + 1, removed: "A", block: false },
  ]);
});

it("keeps supplementary characters intact on both sides of an edit", () => {
  const doc = (text: string) =>
    schema.nodeFromJSON({ type: "doc", content: [paragraph("a", text)] });
  expect(versionDiff(doc("\u{20000}"), doc("\u{20001}"))).toEqual([
    { from: 1, to: 3, removed: "\u{20000}", block: false },
  ]);
});
