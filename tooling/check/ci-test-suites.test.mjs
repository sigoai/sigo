import { expect, test } from "vitest";

import { selectSuite } from "./ci-test-suites.mjs";

test("selects web and desktop-native Playwright suites cleanly after ADR-0087 cutover", () => {
  const combined = ["e2e-real-core", "desktop"];
  expect(selectSuite("e2e-real-core", combined).command).toEqual(
    expect.arrayContaining(["--project=web", "--forbid-only"]),
  );
  expect(selectSuite("desktop-native", combined).command).toEqual(
    expect.arrayContaining(["--project=desktop-native"]),
  );
});
