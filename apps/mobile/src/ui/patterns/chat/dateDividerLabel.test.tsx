import { describe, expect, it } from "vitest";

import { dateDividerLabel } from "./dateDividerLabel.ts";

// Date dividers compute "Today / Yesterday" and time in the local timezone; fixture timestamps use local time so CI (UTC) and local (+08:00) match.
const local = (year: number, month: number, day: number, hour: number, minute = 0) =>
  new Date(year, month - 1, day, hour, minute);
const NOW = local(2026, 11, 24, 12).getTime();

describe("dateDividerLabel", () => {
  it("当天 → 今天，前一天 → 昨天", () => {
    const iso = (date: Date) => date.toISOString();
    expect(dateDividerLabel({ iso: iso(local(2026, 11, 24, 8)), withDay: true, now: NOW })).toBe(
      "Today",
    );
    expect(dateDividerLabel({ iso: iso(local(2026, 11, 23, 23)), withDay: true, now: NOW })).toBe(
      "Yesterday",
    );
  });

  it("earlier in same year formats en-US month/day; prior year includes year", () => {
    expect(
      dateDividerLabel({ iso: local(2026, 11, 1, 8).toISOString(), withDay: true, now: NOW }),
    ).toBe("November 1");
    expect(
      dateDividerLabel({ iso: local(2025, 11, 1, 8).toISOString(), withDay: true, now: NOW }),
    ).toBe("November 1, 2025");
  });

  it("withDay=false 只给本机时区的时间；非法 iso → 空串", () => {
    expect(
      dateDividerLabel({ iso: local(2026, 11, 24, 8, 30).toISOString(), withDay: false, now: NOW }),
    ).toMatch(/08:30/);
    expect(dateDividerLabel({ iso: "nope", withDay: true, now: NOW })).toBe("");
  });
});
