import { expect, it } from "vitest";
import * as Y from "yjs";

import { createDocumentCommentResolver, markdownToYjsState } from "./schema.ts";

function body(markdown: string) {
  const y = new Y.Doc();
  Y.applyUpdate(y, markdownToYjsState(markdown));
  return y;
}

it.each([
  ["one\n\ntwo", "one", "two"],
  ["- first\n  - nested", "nested", "nested"],
  ["| A | B |\n|---|---|\n| first | second |", "first", "second"],
  ["你好 世界", "你好", "世界"],
])("keeps a range through generation changes without editing %s", (markdown, start, end) => {
  const y = body(markdown);
  let writes = 0;
  y.on("update", () => writes++);
  const binding = createDocumentCommentResolver(y, 1);
  let from = 0,
    to = 0;
  binding.doc.descendants((node, pos) => {
    if (node.text?.includes(start)) from = pos + node.text.indexOf(start);
    if (node.text?.includes(end)) to = pos + node.text.indexOf(end) + end.length;
  });
  const anchor = binding.capture(from, to)!;
  expect(anchor.quote).toContain(start);
  expect(anchor.quote).toContain(end);
  for (const generation of [1, 2]) {
    expect(createDocumentCommentResolver(y, generation).resolve(anchor)).toEqual({
      state: "anchored",
      from,
      to,
    });
  }
  expect(writes).toBe(0);
});

it("keeps inserted text inside a range, excludes typing at its edges, and distinguishes removed words and blocks", () => {
  const y = body("Hello world");
  const fragment = y.getXmlFragment("default");
  const text = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
  const anchor = createDocumentCommentResolver(y, 1).capture(7, 12)!;
  const resolve = () => createDocumentCommentResolver(y, 1).resolve(anchor);
  text.insert(11, "!");
  text.insert(6, "new ");
  text.insert(12, "i");
  expect(resolve()).toEqual({ state: "anchored", from: 11, to: 17 });
  text.delete(10, 6);
  expect(resolve()).toMatchObject({ state: "text_removed", from: 0 });
  fragment.delete(0);
  expect(resolve()).toEqual({ state: "detached" });
});

it("supports a whole rule with no quoted text", () => {
  const y = body("---");
  const anchor = createDocumentCommentResolver(y, 1).capture(0, 1)!;
  expect(anchor.quote).toBe("");
  expect(createDocumentCommentResolver(y, 2).resolve(anchor)).toEqual({
    state: "anchored",
    from: 0,
    to: 1,
  });
});

it.each([
  "---",
  "![caption](https://example.com/test.png)",
  "```js\nlet x = 1\n```",
  "| A | B |\n|---|---|\n| one | two |",
])("anchors a whole block without losing its boundaries: %s", (markdown) => {
  const y = body(markdown);
  const binding = createDocumentCommentResolver(y, 1);
  const end = binding.doc.child(0).nodeSize;
  const anchor = binding.capture(0, end)!;
  expect(binding.resolve(anchor)).toEqual({ state: "anchored", from: 0, to: end });
});

it("only looks up the quote in the original block when the endpoints are unavailable", () => {
  const y = body("Hello\n\nHello");
  const binding = createDocumentCommentResolver(y, 1);
  const anchor = binding.capture(8, 13)!;
  expect(binding.resolve({ ...anchor, start: "AAEA", end: "AAEB" })).toEqual({
    state: "anchored",
    from: 8,
    to: 13,
  });
  expect(binding.resolve({ ...anchor, generation: 2, blockId: "gone" })).toEqual({
    state: "detached",
  });
  expect(binding.resolve({ ...anchor, generation: 2, quote: "gone" })).toMatchObject({
    state: "text_removed",
  });
});

it("keeps a reinserted block attached through typing before the next settle", () => {
  const y = body("Alpha\n\nBeta");
  const fragment = y.getXmlFragment("default");
  const anchor = createDocumentCommentResolver(y, 1).capture(1, 6)!;
  const moved = (fragment.get(0) as Y.XmlElement).clone();
  fragment.delete(0);
  fragment.push([moved]);
  const recovered = new WeakMap<typeof anchor, typeof anchor>();
  const resolve = () => createDocumentCommentResolver(y, 1).resolve(anchor, recovered);
  expect(resolve()).toEqual({ state: "anchored", from: 7, to: 12 });
  (moved.get(0) as Y.XmlText).insert(1, "b");
  expect(resolve()).toEqual({ state: "anchored", from: 7, to: 13 });
  expect(createDocumentCommentResolver(y, 2).resolve(anchor, recovered)).toMatchObject({
    state: "text_removed",
  });
});
