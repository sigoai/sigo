import { describe, expect, test } from "vitest";

import { smartRangeInText } from "./pointer/smart-word.ts";

// Cases copied verbatim from Ghostty's pinned commit test table in src/config/url.zig (inputs and expectations preserved).
const CASES: readonly (readonly [input: string, expected: string])[] = [
  ["https://example.com/foo(bar) more", "https://example.com/foo(bar)"],
  ["Link inside (https://example.com) parens", "https://example.com"],
  ["Link period https://example.com. More text.", "https://example.com"],
  ["Link trailing comma https://example.com, more text.", "https://example.com"],
  [
    "match with query url https://example.com?query=1&other=2 and more text.",
    "https://example.com?query=1&other=2",
  ],
  ["dot.http://example.com", "http://example.com"],
  ["IPv6 address https://[2001:db8::1]:8080/path", "https://[2001:db8::1]:8080/path"],
  ["/tmp/test.txt http://www.google.com", "/tmp/test.txt"],
  ["/Users/ghostty.user/code/../example.py hello world", "/Users/ghostty.user/code/../example.py"],
  ["first time ../example.py contributor ", "../example.py"],
  ["[link](/home/user/ghostty.user/example)", "/home/user/ghostty.user/example"],
  ["../test folder/file.txt", "../test folder/file.txt"],
  ["/tmp/test  folder/file.txt", "/tmp/test"],
  [
    "diff --git a/src/font/shaper/harfbuzz.zig b/src/font/shaper/harfbuzz.zig",
    "a/src/font/shaper/harfbuzz.zig",
  ],
  ["src/config/url.zig", "src/config/url.zig"],
  ["app/folder/file.rb:1", "app/folder/file.rb:1"],
  ["modified:   src/config/url.zig", "src/config/url.zig"],
  ["lib/ghostty/terminal.zig:42:10", "lib/ghostty/terminal.zig:42:10"],
];

describe("双击智能选词（Ghostty 的链接规则）", () => {
  test.each(CASES)("%s → %s", (input, expected) => {
    const start = input.indexOf(expected);
    // Double-click lands in the middle of the expected span.
    const range = smartRangeInText(input, start + Math.floor(expected.length / 2));
    expect(range && input.slice(range.startCol, range.endCol + 1)).toBe(expected);
  });

  test("不在 URL / 路径上时没有智能选区（照常按词选）", () => {
    expect(smartRangeInText("hello world", 2)).toBeNull();
    // Two spaces break the path (Ghostty: "/tmp/test  folder/file.txt" only matches /tmp/test).
    expect(smartRangeInText("/tmp/foo  bar", 11)).toBeNull();
  });
});
