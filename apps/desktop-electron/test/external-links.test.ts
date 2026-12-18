import { describe, expect, test } from "vitest";

import { externalLinkTarget } from "../src/external-links.ts";

// Links clicked in a Terminal (Cmd/Ctrl + click, SIGO-148): renderer `window.open` is always denied
// from opening new windows, and only web and mailto links go to the system browser. Terminal output
// is untrusted, so the main process validates the protocol itself.

describe("externalLinkTarget", () => {
  test.each([
    ["https://sigo.example/doc", "https://sigo.example/doc"],
    ["http://localhost:3000/a?b=1", "http://localhost:3000/a?b=1"],
    ["mailto:dev@sigo.example", "mailto:dev@sigo.example"],
  ])("%s 交给系统浏览器", (url, expected) => {
    expect(externalLinkTarget(url)).toBe(expected);
  });

  test.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "sigo-local://workbench/",
    "ssh://host",
    "not a url",
    "",
  ])("%s 不打开", (url) => {
    expect(externalLinkTarget(url)).toBeUndefined();
  });
});
