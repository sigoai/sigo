// @vitest-environment node

import { describe, expect, test } from "vitest";

import { browserDeviceLabel } from "./device-label.ts";

describe("browserDeviceLabel", () => {
  test("detects known browser and OS combinations", () => {
    expect(
      browserDeviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0"),
    ).toEqual({
      name: "Chrome · macOS",
      kind: "browser",
    });
    expect(browserDeviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/130.0")).toEqual({
      name: "Edge · Windows",
      kind: "browser",
    });
  });

  test("falls back to Browser when user agent is unrecognized", () => {
    expect(browserDeviceLabel("CustomAgent/1.0")).toEqual({
      name: "Browser",
      kind: "browser",
    });
    expect(browserDeviceLabel("CustomAgent/1.0 (X11; Linux x86_64)")).toEqual({
      name: "Browser · Linux",
      kind: "browser",
    });
  });
});
