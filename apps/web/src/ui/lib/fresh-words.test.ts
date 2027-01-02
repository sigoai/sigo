import { expect, test } from "vitest";

import { fadedEnd } from "./fresh-words.ts";

test("the newest words fade the most, across elements, and older text has no fade", () => {
  const root = document.createElement("div");
  root.innerHTML = "<p>Known text</p><p>new <strong>bold</strong> end</p>";
  const faded = fadedEnd(root, 12).map(({ name, range }) => [name, range.toString()]);
  expect(faded).toEqual([
    ["fresh-words-1", "end"],
    ["fresh-words-2", " "],
    ["fresh-words-2", "ld"],
    ["fresh-words-3", "bo"],
    ["fresh-words-3", " "],
    ["fresh-words-4", "new"],
  ]);
  expect(fadedEnd(root, 0)).toEqual([]);
  expect(fadedEnd(document.createElement("div"), 5)).toEqual([]);
});
