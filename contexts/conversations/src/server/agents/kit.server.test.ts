import { describe, expect, it } from "vitest";

import { errorNotice, mcpToolName, shownPath, textChangeHunks, versionWithin } from "./kit.ts";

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

describe("adapter kit", () => {
  it("shows paths inside the agent's folder relative to it, and every other path as it is", () => {
    expect(shownPath("/w/repo/apps/a.ts", "/w/repo")).toBe("apps/a.ts");
    expect(shownPath("/w/repo2/a.ts", "/w/repo")).toBe("/w/repo2/a.ts");
    expect(shownPath("/w/repo", "/w/repo")).toBe("/w/repo");
    expect(shownPath("/w/repo/a.ts", undefined)).toBe("/w/repo/a.ts");
  });

  it("names an MCP tool the way Claude Code does", () => {
    expect(mcpToolName("github", "create_issue")).toBe("mcp__github__create_issue");
  });

  it("makes a failure an error row in the turn with its first line, and leaves out an empty detail", () => {
    expect(errorNotice("e1", { detail: "\n  Overloaded \nretry later", at: "t" })).toEqual({
      id: "e1",
      kind: "notice",
      text: "API error",
      tone: "failed",
      detail: "Overloaded",
      midTurn: true,
      at: "t",
    });
    expect(errorNotice("e2", { text: "Error", detail: " " })).toEqual({
      id: "e2",
      kind: "notice",
      text: "Error",
      tone: "failed",
      midTurn: true,
    });
  });

  it("compares versions by major, minor and patch", () => {
    const range = { from: [1, 5, 0], below: [2, 0, 0] };
    expect(versionWithin("1.5.27 (abc)", range)).toBe(true);
    expect(versionWithin("1.4.9", range)).toBe(false);
    expect(versionWithin("2.0.0", range)).toBe(false);
    expect(versionWithin("v1.5.0", range)).toBe(false);
  });
});
