import { describe, expect, test } from "vitest";

import type { ConversationAsk, ConversationEntry } from "../contract.ts";
import { chatPermission, chatPrompt, chatQuestion } from "./chat-permission.ts";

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
      question: "Allow Write hello.txt?",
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

describe("chatQuestion", () => {
  const ask = { question: "Which?", options: [{ label: "A" }, { label: "B" }] };
  const call = {
    id: "c1",
    kind: "tool_call",
    toolUseId: "q1",
    tool: "other",
    name: "AskUserQuestion",
    text: "",
    ask,
  } as const;

  test("is the newest question call's question until it has a result", () => {
    expect(chatQuestion([{ id: "u1", kind: "user", text: "go" }, call])).toEqual(ask);
    expect(
      chatQuestion([
        call,
        { id: "r1", kind: "tool_result", toolUseId: "q1", status: "done", text: "User answered" },
      ]),
    ).toBeUndefined();
    expect(chatQuestion([{ id: "u1", kind: "user", text: "go" }])).toBeUndefined();
  });
});

describe("chatPrompt", () => {
  const inbox = { message: null, title: "codex", blockedAt: Date.parse("2026-12-13T05:39:16Z") };
  const hooked: ConversationEntry[] = [
    { id: "u1", kind: "user", text: "check it" },
    {
      id: "p1",
      kind: "permission",
      toolUseId: "codex-permission-1",
      question: "Run pnpm check?",
      options: [{ key: "1", text: "Yes, proceed" }],
      escape: "No, and tell Codex what to do differently",
      command: "pnpm check",
      at: "2026-12-13T05:39:15Z",
    },
  ];

  test("a hook's request, which core cannot name, counts while it is the newest entry and was asked as core saw the block", () => {
    const prompt = {
      question: "Run pnpm check?",
      options: [
        { key: "1", text: "Yes, proceed" },
        { key: "esc", text: "No, and tell Codex what to do differently" },
      ],
      // The command it would run, exactly, drawn as a command row.
      tool: {
        id: "p1:command",
        kind: "command",
        label: "pnpm check",
        defaultExpanded: true,
        block: {
          label: "Command",
          lines: [{ parts: [{ text: "$ ", tone: "comment" }, { text: "pnpm check" }] }],
        },
      },
    };
    expect(chatPrompt(hooked, inbox)).toMatchObject(prompt);
    // A rollout line written after the report but dated before it is not the turn moving on.
    const late = [
      ...hooked,
      { id: "c1", kind: "assistant", text: "checking", at: "2026-12-13T05:39:14Z" } as const,
    ];
    expect(chatPrompt(late, inbox)).toMatchObject(prompt);
    // The turn moved on, or the request was asked long before this block: Inbox's words with bare keys.
    const later = [
      ...hooked,
      { id: "a1", kind: "assistant", text: "done", at: "2026-12-13T05:39:30Z" } as const,
    ];
    expect(chatPrompt(later, inbox)).toEqual({ question: "codex" });
    expect(chatPrompt(hooked, { ...inbox, blockedAt: inbox.blockedAt + 60_000 })).toEqual({
      question: "codex",
    });
  });

  test("the question tool's question with its options, or only the way to the terminal for several", () => {
    const call = (ask: ConversationAsk): ConversationEntry[] => [
      {
        id: "c1",
        kind: "tool_call",
        toolUseId: "q1",
        tool: "other",
        name: "AskUserQuestion",
        text: "",
        ask,
      },
    ];
    const ask: ConversationAsk = { header: "Scope", question: "Which?", options: [{ label: "A" }] };
    expect(chatPrompt(call(ask), inbox)).toEqual({
      question: "Which?",
      header: "Scope",
      options: [
        { key: "1", text: "A" },
        { key: "2", text: "Other reply…", opensTerminal: true },
      ],
    });
    expect(chatPrompt(call({ ...ask, several: true }), inbox)).toEqual({
      question: "Which?",
      header: "Scope",
      inTerminal: true,
    });
  });

  test("Inbox's own words when the conversation is not open or knows nothing of the request", () => {
    expect(chatPrompt(undefined, { message: "Push now?", title: "claude" })).toEqual({
      question: "Push now?",
    });
    expect(chatPrompt([], { title: "claude" })).toEqual({ question: "claude" });
  });
});
