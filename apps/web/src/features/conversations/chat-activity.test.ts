import type { ConversationEntry } from "@sigo/conversations/contract";
import { describe, expect, test } from "vitest";

import { elapsedLabel, tokensLabel, turnTokens } from "./chat-activity.ts";

const usage = (message: string, output: number) => ({ message, output });

describe("turnTokens", () => {
  test("sums each model message of the current turn once, ignoring earlier turns", () => {
    const entries: ConversationEntry[] = [
      { id: "u0", kind: "user", text: "earlier" },
      { id: "a0", kind: "assistant", text: "old", usage: usage("m0", 5000) },
      { id: "u1", kind: "user", text: "now" },
      { id: "t1", kind: "thinking", text: "", usage: usage("m1", 889) },
      { id: "a1", kind: "assistant", text: "Checking.", usage: usage("m1", 889) },
      {
        id: "c1",
        kind: "tool_call",
        toolUseId: "x",
        tool: "command",
        name: "Bash",
        text: "ls",
        usage: usage("m1", 889),
      },
      { id: "a2", kind: "assistant", text: "Done.", usage: usage("m2", 108) },
    ];
    expect(turnTokens(entries)).toBe(997);
    // A command the user runs starts a turn too, such as a skill the agent then works on.
    expect(
      turnTokens([
        ...entries,
        { id: "m1", kind: "command", text: "/review" },
        { id: "a3", kind: "assistant", text: "Reviewing.", usage: usage("m3", 40) },
      ]),
    ).toBe(40);
  });

  test("is null until the agent reports any usage", () => {
    expect(turnTokens([{ id: "u1", kind: "user", text: "hi" }])).toBeNull();
  });
});

describe("labels", () => {
  test("elapsed time keeps a steady width as it ticks", () => {
    expect(elapsedLabel(14_900)).toBe("14 s");
    expect(elapsedLabel(62_000)).toBe("1 m 02 s");
    expect(elapsedLabel(3_780_000)).toBe("1 h 03 m");
    expect(elapsedLabel(-5)).toBe("0 s");
  });

  test("tokens shorten the way the board writes them", () => {
    expect(tokensLabel(980)).toBe("980 tokens");
    expect(tokensLabel(3_240)).toBe("3.2k tokens");
    expect(tokensLabel(18_400)).toBe("18.4k tokens");
    expect(tokensLabel(1_400_000)).toBe("1.4M tokens");
  });
});
