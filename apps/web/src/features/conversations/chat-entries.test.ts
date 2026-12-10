import { describe, expect, test } from "vitest";

import { toChatEntries, workedFor } from "./chat-entries.ts";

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
    // The call never got its result before the switch, so it no longer shows as running; the turn ended on it, so
    // all of it folds.
    expect(chat[0]).toMatchObject({
      kind: "work",
      entries: [{ kind: "tools", tools: [{ status: "interrupted" }] }],
    });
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

  describe("finished turns (decision 0101)", () => {
    const at = (minute: number, second: number) =>
      new Date(2026, 11, 10, 9, minute, second).toISOString();
    const call = (id: string, minute: number, second: number) => ({
      id,
      kind: "tool_call" as const,
      toolUseId: `t-${id}`,
      tool: "command" as const,
      name: "Bash",
      text: "ls",
      at: at(minute, second),
    });
    const turn = [
      { id: "u1", kind: "user" as const, text: "Fix it", at: at(42, 0) },
      { id: "k1", kind: "thinking" as const, text: "Look first.", at: at(42, 3) },
      call("c1", 42, 5),
      { id: "a1", kind: "assistant" as const, text: "Found it.", at: at(43, 0) },
      call("c2", 44, 0),
      { id: "a2", kind: "assistant" as const, text: "Fixed.", at: at(46, 10) },
      { id: "a3", kind: "assistant" as const, text: "Tests pass.", at: at(46, 12) },
    ];

    test("fold everything before the answer into one line timed from the user's message", () => {
      const chat = toChatEntries(turn);
      expect(chat.map(({ kind, id }) => [kind, id])).toEqual([
        ["user", "u1"],
        ["work", "work-k1"],
        ["markdown", "a2"],
        ["markdown", "a3"],
      ]);
      expect(chat[1]).toMatchObject({
        label: "Worked for 4m 12s",
        entries: [
          { kind: "tools", id: "k1" },
          { kind: "markdown", id: "a1" },
          { kind: "tools", id: "c2" },
        ],
      });
      expect(chat[0]).toMatchObject({ time: "09:42" });
      expect(chat[3]).toMatchObject({ time: "09:46" });
    });

    test("keep every step of the turn in view while the agent is still working", () => {
      expect(toChatEntries(turn, true).map(({ id }) => id)).toEqual([
        "u1",
        "k1",
        "a1",
        "c2",
        "a2",
        "a3",
      ]);
    });

    test("fold earlier turns while the current one is live, and leave a turn with only an answer alone", () => {
      const chat = toChatEntries(
        [
          ...turn,
          { id: "u2", kind: "user", text: "Thanks", at: at(47, 0) },
          { id: "a4", kind: "assistant", text: "You're welcome.", at: at(47, 2) },
          { id: "u3", kind: "user", text: "Run it again", at: at(48, 0) },
          call("c3", 48, 1),
        ],
        true,
      );
      expect(chat.map(({ kind, id }) => [kind, id])).toEqual([
        ["user", "u1"],
        ["work", "work-k1"],
        ["markdown", "a2"],
        ["markdown", "a3"],
        ["user", "u2"],
        ["markdown", "a4"],
        ["user", "u3"],
        ["tools", "c3"],
      ]);
    });
  });

  test("words the work time in the two largest units, and says only Worked without both times", () => {
    const from = "2026-12-10T09:00:00.000Z";
    expect(workedFor(from, "2026-12-10T09:00:00.400Z")).toBe("Worked for 1s");
    expect(workedFor(from, "2026-12-10T09:00:42.000Z")).toBe("Worked for 42s");
    expect(workedFor(from, "2026-12-10T09:04:12.000Z")).toBe("Worked for 4m 12s");
    expect(workedFor(from, "2026-12-10T12:05:09.000Z")).toBe("Worked for 3h 5m");
    expect(workedFor(undefined, from)).toBe("Worked");
    expect(workedFor(from, "later")).toBe("Worked");
  });

  test("leaves the time off a compaction without a usable timestamp", () => {
    expect(toChatEntries([{ id: "c1", kind: "compaction", text: "kept", at: "soon" }])).toEqual([
      { kind: "compaction", id: "c1", text: "kept", time: undefined },
    ]);
  });
});
