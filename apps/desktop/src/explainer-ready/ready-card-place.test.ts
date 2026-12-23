import { expect, test } from "nsh/test";

import { readyCardBottom } from "./ready-card-place.ts";

const card = { paneHeight: 600, cardHeight: 130 };

test("the card sits at the bottom while the prompt is high in the pane", () => {
  expect(readyCardBottom({ ...card, cursorTop: 100, cursorBottom: 117 })).toBe(12);
});

test("the card moves above a prompt at the bottom of the pane", () => {
  // The card ends one line (17) above the prompt: 600 - (560 - 17).
  expect(readyCardBottom({ ...card, cursorTop: 560, cursorBottom: 577 })).toBe(57);
});

test("a pane without room for both shows no card", () => {
  expect(
    readyCardBottom({ paneHeight: 180, cardHeight: 130, cursorTop: 80, cursorBottom: 97 }),
  ).toBe(null);
});
