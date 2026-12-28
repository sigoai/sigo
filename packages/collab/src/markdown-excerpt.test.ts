import { expect, it } from "vitest";

import { markdownExcerpt } from "./schema.ts";

it.each([
  ["Only **Safari 17** is `affected`.\n\nKeep the rest.", "Only Safari 17 is affected."],
  ["## What we know\n\nNot much", "What we know"],
  ["- iPhone, *with* the form\n- iPad", "iPhone, with the form"],
  ["> Quoted\n\nMine", "Quoted"],
  ["地址表单打开时\n点击会丢失", "地址表单打开时 点击会丢失"],
  ["![A trace](https://example.com/a.png)", "A trace"],
  // The files of a comment are its last lines, so one that has nothing else starts with the name of a file.
  ["Look\n\n![shot.png](/v1/a/1)", "Look"],
  ['[report\\_2.pdf](/v1/a/2 "2.4 MB")\n\n![shot.png](/v1/a/1)', "report_2.pdf"],
  ["---\n\nAfter a rule", "After a rule"],
  ["```ts\nconst a = 1;\n```", "const a = 1;"],
])("starts %j with %j", (markdown, line) => {
  expect(markdownExcerpt(markdown)).toBe(line);
});
