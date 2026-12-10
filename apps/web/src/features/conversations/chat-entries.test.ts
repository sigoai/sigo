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

  test("marks a conversation switch with a New conversation divider that ends the turn before it", () => {
    const at = new Date(2026, 11, 10, 9, 5).toISOString();
    const chat = toChatEntries([
      {
        id: "c1",
        kind: "tool_call",
        toolUseId: "t1",
        tool: "command",
        name: "Bash",
        text: "sleep 9",
      },
      { id: "new-conversation-1", kind: "new_conversation", text: "", at },
    ]);
    expect(chat[1]).toEqual({
      kind: "separator",
      id: "new-conversation-1",
      label: "New conversation",
      time: "09:05",
    });
    // The call never got its result before the switch, so it no longer shows as running.
    expect(chat[0]).toMatchObject({ kind: "tools", tools: [{ status: "interrupted" }] });
  });

  test("gives thinking with no text no row, so it neither shows nor joins a group", () => {
    expect(
      toChatEntries([
        { id: "a1", kind: "assistant", text: "Looking" },
        { id: "k1", kind: "thinking", text: "  " },
        { id: "a2", kind: "assistant", text: "Done" },
      ]).map(({ id }) => id),
    ).toEqual(["a1", "a2"]);
  });

  test("leaves the time off a compaction without a usable timestamp", () => {
    expect(toChatEntries([{ id: "c1", kind: "compaction", text: "kept", at: "soon" }])).toEqual([
      { kind: "compaction", id: "c1", text: "kept", time: undefined },
    ]);
  });
});
