import type { ConversationEntry } from "@sigo/conversations/contract";
import { describe, expect, test } from "vitest";

import { elapsedLabel, roundStart } from "./chat-activity.ts";

describe("roundStart", () => {
  test("is the latest message's time, a message sent mid-turn or a command included", () => {
    const entries: ConversationEntry[] = [
      { id: "u0", kind: "user", text: "earlier", at: "2026-12-11T08:00:00.000Z" },
      { id: "a0", kind: "assistant", text: "Working on it.", at: "2026-12-11T08:00:05.000Z" },
      { id: "u1", kind: "user", text: "also this", at: "2026-12-11T08:20:00.000Z" },
      { id: "a1", kind: "assistant", text: "Noted.", at: "2026-12-11T08:20:03.000Z" },
    ];
    expect(roundStart(entries)).toBe(Date.parse("2026-12-11T08:20:00.000Z"));
    expect(
      roundStart([
        ...entries,
        { id: "m1", kind: "command", text: "/review", at: "2026-12-11T09:00:00.000Z" },
      ]),
    ).toBe(Date.parse("2026-12-11T09:00:00.000Z"));
  });

  test("is null when the round's start is not loaded or has no time", () => {
    expect(roundStart([{ id: "a0", kind: "assistant", text: "Still going." }])).toBeNull();
    expect(roundStart([{ id: "u1", kind: "user", text: "hi" }])).toBeNull();
  });
});

describe("labels", () => {
  test("elapsed time keeps a steady width as it ticks", () => {
    expect(elapsedLabel(14_900)).toBe("14 s");
    expect(elapsedLabel(62_000)).toBe("1 m 02 s");
    expect(elapsedLabel(3_780_000)).toBe("1 h 03 m");
    expect(elapsedLabel(-5)).toBe("0 s");
  });
});
