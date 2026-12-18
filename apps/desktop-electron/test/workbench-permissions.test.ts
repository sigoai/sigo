import { describe, expect, test } from "vitest";

import { grantsWorkbenchPermission } from "../src/workbench-permissions.ts";

// Workbench session permissions (SIGO-187): allow only the terminal renderer to read local fonts
// (`local-fonts`, queryLocalFonts) on the workbench's own pages; deny all other permissions,
// matching the previous deny-all behavior.
const isWorkbench = (url: string) => url.startsWith("sigo-workbench://app/");

describe("grantsWorkbenchPermission", () => {
  test.each([
    ["local-fonts", "sigo-workbench://app/", true],
    ["local-fonts", "https://evil.example/", false],
    ["local-fonts", "", false],
    ["notifications", "sigo-workbench://app/", false],
    ["media", "sigo-workbench://app/", false],
    ["clipboard-read", "sigo-workbench://app/", false],
  ])("%s @ %s → %s", (permission, origin, expected) => {
    expect(grantsWorkbenchPermission(permission, origin, isWorkbench)).toBe(expected);
  });
});
