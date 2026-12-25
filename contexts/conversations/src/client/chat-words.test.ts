import { ChatLimitsSchema, ChatLimitWindowSchema, createProto } from "@sigo/daemon-protocol";
import { expect, test } from "vitest";

import { dayLabel, elapsed, limitUpdatedNote, limitWindowNote, timeOfDay } from "./chat-words.ts";

const local = (day: number, hours: number, minutes = 0) =>
  new Date(2026, 10, day, hours, minutes).getTime();
// Friday, November 20, 2026 on this device's clock.
const NOW = local(20, 9, 30);

test("time that ran is short, and never negative", () => {
  expect([-5000, 0, 4900, 60_000, 65 * 60_000, 2 * 3_600_000].map(elapsed)).toEqual([
    "0s",
    "0s",
    "4s",
    "1m",
    "1h 5m",
    "2h",
  ]);
});

test("a time of day has no leading zero and midnight is 0", () => {
  expect([local(20, 9, 5), local(20, 0, 5), local(20, 18, 20)].map(timeOfDay)).toEqual([
    "9:05",
    "0:05",
    "18:20",
  ]);
});

test("a day is named from this device's calendar", () => {
  expect(
    [local(20, 8, 52), local(19, 23, 59), local(4, 18, 20)].map((at) => dayLabel(at, NOW)),
  ).toEqual(["Today, 8:52", "Yesterday, 23:59", "Nov 4, 18:20"]);
});

test("a limit says when it starts again", () => {
  const note = (window: { usedPercent?: number; resetsAt?: number; paidCredits?: boolean }) =>
    limitWindowNote(createProto(ChatLimitWindowSchema, window), NOW);
  expect(note({ usedPercent: 28, resetsAt: local(20, 15, 40) })).toBe("resets at 15:40");
  expect(note({ usedPercent: 16, resetsAt: local(23, 9) })).toBe("resets Monday, 9:00");
  expect(note({ usedPercent: 16, resetsAt: local(30, 9) })).toBe("resets Nov 30, 9:00");
  expect(note({ usedPercent: 100, resetsAt: local(23, 9), paidCredits: true })).toBe(
    "now on paid credits",
  );
  expect(note({ resetsAt: local(20, 8) })).toBe("reset at 8:00, no number yet");
  expect(note({ resetsAt: local(19, 8) })).toBe("reset since, no number yet");
  expect(note({ usedPercent: 5 })).toBe("");
});

test("limits say when they were reported", () => {
  const note = (reportedAt: number) =>
    limitUpdatedNote(createProto(ChatLimitsSchema, { reportedAt }), NOW);
  expect(note(NOW - 20_000)).toBe("Updated just now");
  expect(note(NOW - 2 * 60_000)).toBe("Updated 2 min ago");
  expect(note(local(20, 8))).toBe("Updated today, 8:00");
  expect(note(local(19, 18, 20))).toBe("Updated yesterday, 18:20");
  expect(note(local(4, 18, 20))).toBe("Updated Nov 4, 18:20");
});
