import { describe, expect, test } from "vitest";

import { toChatEntries } from "./chat-entries.ts";

describe("toChatEntries", () => {
  test("maps user and assistant entries to the chat view, keeping source ids", () => {
    expect(
      toChatEntries([
        { id: "u1", kind: "user", text: "hi" },
        { id: "a1", kind: "assistant", text: "hello there" },
      ]),
    ).toEqual([
      { kind: "user", id: "u1", text: "hi" },
      { kind: "agent", id: "a1", spans: ["hello there"] },
    ]);
  });
});
