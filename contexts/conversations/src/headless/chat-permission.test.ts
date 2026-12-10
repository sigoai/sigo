import { describe, expect, test } from "vitest";

import type { ConversationEntry } from "../contract.ts";
import { chatPermission } from "./chat-permission.ts";

const entries: ConversationEntry[] = [
  { id: "u1", kind: "user", text: "please edit a file" },
  {
    id: "t1",
    kind: "tool_call",
    toolUseId: "tc1",
    tool: "edit",
    name: "write_file",
    text: "hello.txt",
    file: "/work/hello.txt",
  },
  {
    id: "p1",
    kind: "permission",
    toolUseId: "tc1",
    question: "Allow Write hello.txt?",
    options: [
      { key: "1", text: "Allow" },
      { key: "2", text: "Deny" },
    ],
    hunks: [{ oldStart: 0, newStart: 1, lines: ["+hello"] }],
    added: 1,
    removed: 0,
  },
];

describe("chatPermission", () => {
  test("offers the protocol's options and the edit's change while Inbox waits on that question", () => {
    expect(chatPermission(entries, "Allow Write hello.txt?")).toEqual({
      options: [
        { key: "1", text: "Allow" },
        { key: "2", text: "Deny" },
      ],
      tool: {
        id: "t1",
        kind: "edit",
        label: "Edit",
        summary: "hello.txt",
        counts: { added: 1, removed: 0 },
        defaultExpanded: true,
        block: {
          label: "Changes",
          rest: "1 hunk",
          lines: [
            {
              num: "",
              sign: " ",
              hunk: true,
              parts: [{ text: "@@ -0,0 +1,1 @@", tone: "comment" }],
            },
            { num: "1", sign: "+", parts: [{ text: "hello" }] },
          ],
        },
      },
    });
  });

  test("offers nothing for another request, or one the conversation has not caught up with", () => {
    expect(chatPermission(entries, "Proceed with the push?")).toBeUndefined();
    expect(chatPermission(entries.slice(0, 2), "Allow Write hello.txt?")).toBeUndefined();
  });
});
