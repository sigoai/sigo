import { describe, expect, test } from "vitest";

import { resolveShellLayout } from "./shell-layout.ts";

// Expected widths come from rule M15 (docs/design/rules/main-window.md).

const wide = { folded: false, drawerOpen: false };

describe("a window gives up its sides before its page", () => {
  test("a wide window shows the sidebar beside the page and allows splits", () => {
    expect(resolveShellLayout({ ...wide, width: 1080 })).toEqual({
      sidebar: "inline",
      onePane: false,
    });
  });

  test("below 1080px one pane is left, beside the sidebar", () => {
    expect(resolveShellLayout({ ...wide, width: 1079 })).toEqual({
      sidebar: "inline",
      onePane: true,
    });
    expect(resolveShellLayout({ ...wide, width: 820 }).sidebar).toBe("inline");
  });

  test("below 820px the sidebar folds and its button shows it over the page", () => {
    expect(resolveShellLayout({ ...wide, width: 819 }).sidebar).toBe("folded");
    expect(resolveShellLayout({ ...wide, width: 390, drawerOpen: true }).sidebar).toBe("over");
  });

  test("a wider window brings the sidebar back, unless the person folded it", () => {
    expect(resolveShellLayout({ width: 1440, folded: false, drawerOpen: true }).sidebar).toBe(
      "inline",
    );
    expect(resolveShellLayout({ width: 1440, folded: true, drawerOpen: true }).sidebar).toBe(
      "folded",
    );
  });
});
