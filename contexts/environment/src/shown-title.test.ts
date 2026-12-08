import { describe, expect, it } from "vitest";

import { shownTitle } from "./contract.ts";

describe("shownTitle", () => {
  it("strips leading, prefixed, and trailing agent spinner frames while preserving bare spinners", () => {
    expect(shownTitle("✳ Fix the tests")).toBe("Fix the tests");
    expect(shownTitle("⠋ working")).toBe("working");
    expect(shownTitle("◐ ✳  two of them")).toBe("two of them");
    expect(shownTitle("OC ⠋ Cleanup task")).toBe("OC Cleanup task");
    expect(shownTitle("OC ✳ Cleanup task")).toBe("OC Cleanup task");
    expect(shownTitle("Working on task ⠋")).toBe("Working on task");
    expect(shownTitle("Working on task ◐ ✳")).toBe("Working on task");
    expect(shownTitle("✳ Working on task ⠋")).toBe("Working on task");
    expect(shownTitle("~/Projects/herdr")).toBe("~/Projects/herdr");
    expect(shownTitle("π - pi")).toBe("π - pi");
    expect(shownTitle("✳")).toBe("✳");
    expect(shownTitle("⠋")).toBe("⠋");
  });
});
