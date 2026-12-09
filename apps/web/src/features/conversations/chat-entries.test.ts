import { describe, expect, test } from "vitest";

import { toChatEntries } from "./chat-entries.ts";

describe("toChatEntries", () => {
  test("maps user and assistant entries to the chat view, keeping source ids", () => {
    expect(
      toChatEntries([
        { id: "u1", kind: "user", text: "hi" },
        { id: "a1", kind: "assistant", text: "hello **there**" },
      ]),
    ).toEqual([
      { kind: "user", id: "u1", text: "hi" },
      { kind: "markdown", id: "a1", text: "hello **there**" },
    ]);
  });

  test("maps a compaction to a boundary stamped with its local clock time", () => {
    const at = new Date(2026, 11, 9, 12, 40).toISOString();
    expect(toChatEntries([{ id: "c1", kind: "compaction", text: "kept", at }])).toEqual([
      { kind: "compaction", id: "c1", text: "kept", time: "12:40" },
    ]);
  });

  test("leaves the time off a compaction without a usable timestamp", () => {
    expect(toChatEntries([{ id: "c1", kind: "compaction", text: "kept", at: "soon" }])).toEqual([
      { kind: "compaction", id: "c1", text: "kept", time: undefined },
    ]);
  });
});
