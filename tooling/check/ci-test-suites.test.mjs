import { expect, test } from "vitest";

import { selectSuite } from "./ci-test-suites.mjs";

test("assigns web image paste to Desktop in a combined plan and keeps standalone coverage", () => {
  const combined = ["e2e-real-core", "desktop"];
  expect(selectSuite("e2e-real-core", combined).command).toEqual(
    expect.arrayContaining(["--grep-invert", "@image-paste-web"]),
  );
  expect(selectSuite("desktop-web-paste", combined).command).toEqual(
    expect.arrayContaining(["--grep", "@image-paste-web"]),
  );
  expect(selectSuite("e2e-real-core", ["e2e-real-core"]).command).not.toContain("@image-paste-web");
  expect(selectSuite("desktop-web-paste").command).toEqual(
    expect.arrayContaining(["--grep", "@image-paste-web"]),
  );
});
