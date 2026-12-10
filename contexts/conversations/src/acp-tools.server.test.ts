import { describe, expect, it } from "vitest";

import { textChangeHunks } from "./server/acp-tools.ts";

describe("textChangeHunks", () => {
  it("shows a changed line with up to three lines of context on each side", () => {
    const before = "a\nb\nc\nd\ne\nf\ng\nh\n";
    const after = "a\nb\nc\nd\nE\nf\ng\nh\n";
    expect(textChangeHunks(before, after)).toEqual([
      { oldStart: 2, newStart: 2, lines: [" b", " c", " d", "-e", "+E", " f", " g", " h"] },
    ]);
  });

  it("shows a new file as added lines, and nothing for an unchanged one", () => {
    expect(textChangeHunks(undefined, "one\ntwo\n")).toEqual([
      { oldStart: 0, newStart: 1, lines: ["+one", "+two"] },
    ]);
    expect(textChangeHunks("same\n", "same\n")).toEqual([]);
  });
});
