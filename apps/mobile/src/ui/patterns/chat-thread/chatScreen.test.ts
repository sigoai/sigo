import { ChatScreenSchema, createProto } from "@sigo/daemon-protocol";
import { expect, it } from "vitest";

import { cssColor, screenLines } from "./chatScreen.ts";

const screen = (cursorLine: number, cursorColumn: number) =>
  screenLines(
    createProto(ChatScreenSchema, {
      lines: [{ spans: [{ text: "> ab", bold: true }] }, { spans: [] }],
      cursorLine,
      cursorColumn,
    }),
  ).map((spans) => spans.map(({ text, inverse }) => (inverse ? `[${text}]` : text)));

it("draws the cursor in reverse on the cell it stands on", () => {
  expect(screen(0, 2)).toEqual([["> ", "[a]", "b"], []]);
});

it("draws a cursor past the end of its line, and none when the screen hides it", () => {
  expect(screen(0, 6)).toEqual([["> ab", "  ", "[ ]"], []]);
  expect(screen(1, 0)).toEqual([["> ab"], ["[ ]"]]);
  expect(screen(-1, 0)).toEqual([["> ab"], []]);
});

it("writes a terminal color for a style", () => {
  expect(cssColor(0x00ff0a)).toBe("#00ff0a");
});
