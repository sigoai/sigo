import { describe, expect, test } from "vitest";

import { isApiPath } from "../src/workbench-paths.ts";

// Local workbench protocol path routing (ADR-0011, SIGO-118 B2/B3): `/api/` is the only
// non-page prefix; neither encoded variants nor extra slashes may turn an API path into a page path
// and receive the SPA shell.

describe("isApiPath", () => {
  test.each([
    ["/api", true],
    ["/api/", true],
    ["/api/terminals", true],
    ["/API/terminals", true],
    ["/%61pi/terminals", true],
    ["//api/terminals", true],
    ["///api", true],
    ["/apix/terminals", false],
    ["/assets/api.js", false],
    ["/", false],
    ["", false],
    ["/computers/x/api", false],
    ["/%E0%A4%A/api", false],
  ])("%s → %s", (pathname, expected) => {
    expect(isApiPath(pathname)).toBe(expected);
  });
});
