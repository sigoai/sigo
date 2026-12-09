import { describe, expect, it } from "vitest";

import { decodeConversationsResponse, MAX_CONVERSATIONS_MESSAGE_BYTES } from "./contract.ts";
import type { ConversationEntry } from "./contract.ts";
import { chunkWithinBudget, fitEntry, latestWithinBudget } from "./server/frame-budget.ts";

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const entry = (id: string, text: string): ConversationEntry => ({ id, kind: "assistant", text });

describe("frame budget", () => {
  it("truncates an entry that cannot fit a frame on its own, without splitting a surrogate pair", () => {
    const fitted = fitEntry(entry("a", "😀".repeat(400)), 300);
    expect(bytes(fitted) + 1).toBeLessThanOrEqual(300);
    expect(fitted.text).toMatch(/^(😀)+\n\n\[Truncated: too long to show in Chat\]$/);
    const small = entry("b", "short");
    expect(fitEntry(small, 300)).toBe(small);
  });

  it("opens with the newest entries that fit together, in transcript order", () => {
    const entries = ["1", "2", "3", "4"].map((id) => entry(id, "x".repeat(40)));
    const one = bytes(entries[0]) + 1;
    expect(latestWithinBudget(entries, 50, one * 2).map(({ id }) => id)).toEqual(["3", "4"]);
    expect(latestWithinBudget(entries, 1, one * 10).map(({ id }) => id)).toEqual(["4"]);
  });

  it("splits appended entries into frames that each fit", () => {
    const entries = ["1", "2", "3"].map((id) => entry(id, "x".repeat(40)));
    const one = bytes(entries[0]) + 1;
    expect(chunkWithinBudget(entries, one * 2).map((chunk) => chunk.map(({ id }) => id))).toEqual([
      ["1", "2"],
      ["3"],
    ]);
  });
});

describe("message size limit", () => {
  it("counts UTF-8 bytes, not characters", () => {
    // Under the limit in characters, over it in bytes: every CJK character takes three.
    const text = "字".repeat(Math.floor(MAX_CONVERSATIONS_MESSAGE_BYTES / 2));
    const frame = JSON.stringify({ id: 1, op: "entries", entries: [entry("a", text)] });
    expect(frame.length).toBeLessThan(MAX_CONVERSATIONS_MESSAGE_BYTES);
    expect(decodeConversationsResponse(frame)).toBeUndefined();
    expect(decodeConversationsResponse(new TextEncoder().encode(frame))).toBeUndefined();
  });
});
