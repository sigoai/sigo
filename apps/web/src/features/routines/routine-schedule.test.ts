import {
  formatPresetHelp,
  formatRoutineTrigger,
  formatUtcOffset,
  presetToUtcCron,
  utcCronToPreset,
} from "@sigo/routines/headless";
import { describe, expect, test } from "vitest";

const UTC_PLUS_8 = 480;
const UTC_MINUS_5 = -300;
const UTC_PLUS_5_30 = 330;

describe("local schedule presets to UTC cron", () => {
  test("same-day conversions keep the days", () => {
    expect(presetToUtcCron("weekdays", "09:00", UTC_PLUS_8)).toBe("0 1 * * 1-5");
    expect(presetToUtcCron("monday", "09:00", UTC_MINUS_5)).toBe("0 14 * * 1");
    expect(presetToUtcCron("daily", "09:00", UTC_PLUS_5_30)).toBe("30 3 * * *");
  });

  test("an early local time wraps back to the previous UTC day", () => {
    expect(presetToUtcCron("weekdays", "07:00", UTC_PLUS_8)).toBe("0 23 * * 0-4");
    expect(presetToUtcCron("monday", "03:00", UTC_PLUS_5_30)).toBe("30 21 * * 0");
  });

  test("a late local time wraps forward to the next UTC day", () => {
    expect(presetToUtcCron("weekdays", "22:00", UTC_MINUS_5)).toBe("0 3 * * 2-6");
    expect(presetToUtcCron("daily", "23:30", UTC_MINUS_5)).toBe("30 4 * * *");
  });

  test("an invalid time gives no cron", () => {
    expect(presetToUtcCron("daily", "25:00", 0)).toBeNull();
    expect(presetToUtcCron("daily", "9am", 0)).toBeNull();
  });
});

describe("UTC cron back to a local preset", () => {
  test("reads the presets back in local time", () => {
    expect(utcCronToPreset("0 1 * * 1-5", UTC_PLUS_8)).toEqual({
      preset: "weekdays",
      time: "09:00",
    });
    expect(utcCronToPreset("0 23 * * 0-4", UTC_PLUS_8)).toEqual({
      preset: "weekdays",
      time: "07:00",
    });
    expect(utcCronToPreset("0 3 * * 2-6", UTC_MINUS_5)).toEqual({
      preset: "weekdays",
      time: "22:00",
    });
    expect(utcCronToPreset("30 21 * * 0", UTC_PLUS_5_30)).toEqual({
      preset: "monday",
      time: "03:00",
    });
    expect(utcCronToPreset("30 3 * * *", UTC_PLUS_5_30)).toEqual({
      preset: "daily",
      time: "09:00",
    });
    expect(utcCronToPreset("0 9 * * 1,2,3,4,5", 0)).toEqual({ preset: "weekdays", time: "09:00" });
  });

  test("anything that is not a preset is null", () => {
    expect(utcCronToPreset("0 9 * * 0,6", 0)).toBeNull();
    expect(utcCronToPreset("*/5 * * * *", 0)).toBeNull();
    expect(utcCronToPreset("0 9 1 * *", 0)).toBeNull();
    expect(utcCronToPreset("0 0 * * 7", 0)).toBeNull();
    expect(utcCronToPreset("0 9 * *", 0)).toBeNull();
  });
});

describe("schedule copy", () => {
  test("names the viewer's offset", () => {
    expect(formatUtcOffset(UTC_PLUS_8)).toBe("UTC+8");
    expect(formatUtcOffset(UTC_MINUS_5)).toBe("UTC-5");
    expect(formatUtcOffset(UTC_PLUS_5_30)).toBe("UTC+5:30");
    expect(formatPresetHelp("weekdays", "09:00", UTC_PLUS_8)).toBe(
      "Mon–Fri at 09:00, your time (UTC+8)",
    );
  });

  test("rows show presets in local time and fall back to the contract summary", () => {
    const cron = (expression: string) =>
      ({ kind: "schedule", scheduleKind: "cron", cron: expression, timezone: "UTC" }) as const;
    expect(formatRoutineTrigger(cron("0 1 * * 1-5"), UTC_PLUS_8)).toBe("Weekdays at 09:00");
    expect(formatRoutineTrigger(cron("0 9 1 * *"), UTC_PLUS_8)).toBe("Cron 0 9 1 * * (UTC)");
    expect(
      formatRoutineTrigger(
        { kind: "schedule", scheduleKind: "interval", intervalMs: 30 * 60_000 },
        UTC_PLUS_8,
      ),
    ).toBe("Every 30 min");
  });
});
