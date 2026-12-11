import { describe, expect, it } from "vitest";

import { restoreDeadlineLabel } from "./workspace-delete-dialog.tsx";
import { restoreTimeLeft } from "./workspace-switcher.tsx";

const HOUR = 60 * 60 * 1000;
const UNTIL = Date.UTC(2026, 11, 16, 12);

describe("restoreTimeLeft", () => {
  it("counts whole days left and turns urgent on the last day", () => {
    expect(restoreTimeLeft(UNTIL, UNTIL - 7 * 24 * HOUR + 1)).toEqual({
      label: "6 days left",
      urgent: false,
    });
    expect(restoreTimeLeft(UNTIL, UNTIL - 36 * HOUR)).toEqual({
      label: "1 day left",
      urgent: false,
    });
    expect(restoreTimeLeft(UNTIL, UNTIL - 23 * HOUR)).toEqual({
      label: "Less than 1 day left",
      urgent: true,
    });
  });
});

describe("restoreDeadlineLabel", () => {
  it("writes the deadline as a short month and day", () => {
    expect(restoreDeadlineLabel(UNTIL)).toBe("Dec 16");
  });
});
