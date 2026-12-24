import { expect, test } from "vitest";

import { joinPath, shellWord, splitPath } from "./file-paths.ts";

test("joins and splits paths of the computer's own system", () => {
  expect(joinPath("/repo/", "src/a.ts")).toBe("/repo/src/a.ts");
  expect(joinPath("/", "a.ts")).toBe("/a.ts");
  expect(joinPath("C:\\repo", "src/a.ts")).toBe("C:\\repo\\src\\a.ts");
  expect(splitPath("src/deep/a.ts")).toEqual({ name: "a.ts", folder: "src/deep" });
  expect(splitPath("a.ts")).toEqual({ name: "a.ts", folder: "" });
  expect(splitPath("C:\\repo\\a.ts")).toEqual({ name: "a.ts", folder: "C:\\repo" });
  expect(splitPath("odd\\name.ts")).toEqual({ name: "odd\\name.ts", folder: "" });
});

test("quotes a path as one word, so a file name cannot run a command", () => {
  expect(shellWord("/repo/src/a-1.ts")).toBe("/repo/src/a-1.ts");
  expect(shellWord("/repo/my notes.md")).toBe("'/repo/my notes.md'");
  expect(shellWord("/repo/$(rm -rf ~).md")).toBe("'/repo/$(rm -rf ~).md'");
  expect(shellWord("/repo/it's.md")).toBe(`'/repo/it'\\''s.md'`);
  expect(shellWord("C:\\My Files\\a.ts")).toBe('"C:\\My Files\\a.ts"');
});

test("refuses a path that would press Enter or send an escape sequence", () => {
  expect(shellWord("/repo/a\nrm -rf ~")).toBeUndefined();
  expect(shellWord("/repo/\u001b[201~x")).toBeUndefined();
  expect(shellWord("")).toBeUndefined();
});
