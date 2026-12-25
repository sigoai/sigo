import { expect, test } from "nsh/test";

import type { ChatLimits, ChatLimitWindow } from "./chat-state.ts";
import {
  dayLabel,
  elapsed,
  limitUpdatedNote,
  limitWindowNote,
  startsDay,
  timeOfDay,
} from "./chat-words.ts";

// Same cases as contexts/conversations/src/client/chat-words.test.ts.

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

test("days and times of day are this device's", () => {
  expect([local(20, 9, 5), local(20, 0, 5), local(20, 18, 20)].map(timeOfDay)).toEqual([
    "9:05",
    "0:05",
    "18:20",
  ]);
  expect(
    [local(20, 8, 52), local(19, 23, 59), local(4, 18, 20)].map((at) => dayLabel(at, NOW)),
  ).toEqual(["Today, 8:52", "Yesterday, 23:59", "Nov 4, 18:20"]);
});

test("a day is named once, above its first row", () => {
  expect(startsDay(undefined, local(20, 8))).toBe(true);
  expect(startsDay(local(19, 23, 59), local(20, 0, 1))).toBe(true);
  expect(startsDay(local(20, 8), local(20, 9))).toBe(false);
  // A row without a time says nothing about its day.
  expect(startsDay(0, local(20, 9))).toBe(false);
  expect(startsDay(local(19, 8), 0)).toBe(false);
});

test("a limit says when it starts again", () => {
  const note = (window: Partial<ChatLimitWindow>) =>
    limitWindowNote(
      { name: "5 hours", usedPercent: null, resetsAt: 0, paidCredits: false, ...window },
      NOW,
    );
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
  const note = (reportedAt: number) => limitUpdatedNote({ reportedAt } as ChatLimits, NOW);
  expect(note(NOW - 20_000)).toBe("Updated just now");
  expect(note(NOW - 2 * 60_000)).toBe("Updated 2 min ago");
  expect(note(local(20, 8))).toBe("Updated today, 8:00");
  expect(note(local(19, 18, 20))).toBe("Updated yesterday, 18:20");
  expect(note(local(4, 18, 20))).toBe("Updated Nov 4, 18:20");
});
