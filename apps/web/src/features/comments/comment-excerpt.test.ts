import { expect, it } from "vitest";

import { commentExcerpt } from "./comment-excerpt.ts";

it.each([
  ["Only **Safari 17** is `affected`.\n\nKeep the rest.", "Only Safari 17 is affected."],
  ["## What we know\n\nNot much", "What we know"],
  ["- iPhone, *with* the form\n- iPad", "iPhone, with the form"],
  ["> Quoted\n\nMine", "Quoted"],
  ["地址表单打开时\n点击会丢失", "地址表单打开时 点击会丢失"],
  ["![A trace](https://example.com/a.png)", "A trace"],
  ["---\n\nAfter a rule", "After a rule"],
  ["```ts\nconst a = 1;\n```", "const a = 1;"],
])("starts %j with %j", (markdown, line) => {
  expect(commentExcerpt(markdown)).toBe(line);
});
