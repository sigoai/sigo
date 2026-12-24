import type { VtEvent } from "@sigo/terminal-engine/parser";
import { expect, test } from "vitest";

import { ProgramClipboard } from "./program-clipboard.ts";

const copy = (text: string, target: "standard" | "primary" = "standard"): VtEvent => ({
  kind: "clipboard",
  target,
  text,
});

test("stored output never copies, and new output does", () => {
  const clipboard = new ProgramClipboard();
  clipboard.replaying();
  // The first piece can take long to arrive.
  expect(clipboard.output([copy("old")], 5000)).toBeUndefined();
  expect(clipboard.output([copy("old")], 5900)).toBeUndefined();
  expect(clipboard.output([copy("new")], 6900)).toBe("new");
  clipboard.replaying();
  expect(clipboard.output([copy("old")], 9000)).toBeUndefined();
  clipboard.answered();
  expect(clipboard.output([copy("a"), { kind: "bell" }, copy("b")], 9001)).toBe("b");
});

test("only the standard clipboard, up to one mebibyte", () => {
  const clipboard = new ProgramClipboard();
  clipboard.answered();
  expect(clipboard.output([copy("x", "primary")], 0)).toBeUndefined();
  expect(clipboard.output([copy("x".repeat(1024 * 1024))], 0)).toHaveLength(1024 * 1024);
  expect(clipboard.output([copy("x".repeat(1024 * 1024 + 1))], 0)).toBeUndefined();
  // Three bytes each in UTF-8.
  expect(clipboard.output([copy("\u4e2d".repeat(400_000))], 0)).toBeUndefined();
});
