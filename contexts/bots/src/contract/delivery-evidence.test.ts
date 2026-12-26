import { describe, expect, it } from "vitest";

import { basisText, changesText, changeText, fileText, missingChanges } from "../contract.ts";

const captured = { files: [], totalFiles: 0, addedLines: 0, removedLines: 0, leftOut: [] };

describe("the words for what Sigo captured", () => {
  it("tells no repository, no changes and not captured apart", () => {
    expect(changesText({ kind: "no_repository" })).toBe("No repository: changes not captured");
    expect(changesText({ kind: "captured", ...captured })).toBe("No changes");
    expect(changesText({ kind: "not_captured", why: "Git failed." })).toBe(
      "Changes not captured: Git failed.",
    );
    expect(
      changesText({ kind: "captured", ...captured, totalFiles: 1, addedLines: 3, removedLines: 1 }),
    ).toBe("1 file changed, +3 -1");
  });

  it("names how a file changed and what the list leaves out", () => {
    const lines = { added: 1, removed: 2 };
    expect(fileText({ path: "a.ts", kind: "modified", lines })).toBe("a.ts, +1 -2");
    expect(fileText({ path: "b.ts", previousPath: "a.ts", kind: "renamed", lines })).toBe(
      "a.ts to b.ts, renamed, +1 -2",
    );
    expect(fileText({ path: "a.png", kind: "added" })).toBe("a.png, added, not text");
    expect(
      missingChanges({
        ...captured,
        totalFiles: 2,
        leftOut: [
          { path: "big", reason: "too_large" },
          { path: "lib", reason: "nested_repository" },
        ],
      }),
    ).toEqual([
      "2 more changed files are not listed.",
      "Not captured: big is too large.",
      "Not captured: lib is a repository of its own.",
    ]);
  });

  it("says why a change has no lines and what shows a finding", () => {
    expect(changeText({ patch: "+a" })).toBe("+a");
    expect(changeText({ noPatch: "not_text" })).toBe("This file is not text.");
    expect(basisText({ item: "x", finding: "not_verified" })).toBeUndefined();
    expect(
      basisText({
        item: "x",
        finding: "met",
        basis: { kind: "command", command: "npm test", ending: "exit code 0", output: "" },
      }),
    ).toBe("The agent ran: npm test (exit code 0)");
  });
});
