import { expect, test } from "vitest";

import { stackSections } from "./changes-stack.tsx";

const entry = (path: string, added: number | null, binary = false) =>
  ({ path, status: "modified", added, removed: 0, binary }) as const;

test("puts the files one under the other, and guesses the height of one that was not read", () => {
  const sections = stackSections(
    [entry("a.ts", 4), entry("b.png", null, true), entry("c.lock", 5_000), entry("d.ts", 1)],
    { "a.ts": 6.25 },
    16,
  );
  // The first file has no head. A head is 64px, a note 40px, and a line 22px.
  expect(sections.map(({ top, height }) => [top, height])).toEqual([
    [0, 100],
    [100, 104],
    [204, 104],
    [308, 218],
  ]);
});
