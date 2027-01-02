import { expect, test } from "vitest";

import { fadeInlines, withStrength } from "./freshInlines.ts";

test("the newest words fade the most and keep their form", () => {
  const inlines = [
    { kind: "text", text: "Known " },
    { kind: "bold", text: "bold" },
    { kind: "text", text: " end" },
  ] as const;
  expect(fadeInlines(inlines, 8)).toEqual([
    { kind: "text", text: "Known " },
    { kind: "bold", text: "bo", strength: 0.9 },
    { kind: "bold", text: "ld", strength: 0.71 },
    { kind: "text", text: " e", strength: 0.51 },
    { kind: "text", text: "nd", strength: 0.32 },
  ]);
  expect(fadeInlines(inlines, 0)).toBe(inlines);
  expect(withStrength("#FFFFFF", 0.32)).toBe("#FFFFFF52");
});
