import { describe, expect, test } from "vitest";

import type { ConversationAsk, ConversationEntry } from "../contract.ts";
import {
  chatAnswerKeys,
  chatAsked,
  chatPermission,
  chatPrompt,
  chatPromptKeys,
  chatQuestion,
  promptIdentity,
} from "./chat-permission.ts";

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
      source: "p1",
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

describe("chatPermission with a hook's change", () => {
  test("draws the files a change would touch as one edit row, each file's lines under its name, unnumbered", () => {
    const asked: ConversationEntry[] = [
      {
        id: "p1",
        kind: "permission",
        toolUseId: "codex-permission-1",
        question: "Would you like to make the following edits?",
        options: [{ key: "1", text: "Yes, proceed" }],
        files: [
          { path: "src/a.ts", change: "update", lines: ["@@ main", " keep", "-old", "+new"] },
          { path: "notes.md", change: "add", lines: ["+hello"] },
        ],
      },
    ];
    expect(chatPermission(asked, "Would you like to make the following edits?")?.tool).toEqual({
      id: "p1:change",
      kind: "edit",
      label: "Edit",
      summary: "2 files",
      counts: { added: 2, removed: 1 },
      defaultExpanded: true,
      block: {
        label: "Changes",
        lines: [
          { num: "", sign: " ", hunk: true, parts: [{ text: "src/a.ts", tone: "caption" }] },
          { num: "", sign: " ", hunk: true, parts: [{ text: "@@ main", tone: "comment" }] },
          { num: "", sign: " ", parts: [{ text: "keep" }] },
          { num: "", sign: "-", parts: [{ text: "old" }] },
          { num: "", sign: "+", parts: [{ text: "new" }] },
          { num: "", sign: " ", hunk: true, parts: [{ text: "notes.md (new)", tone: "caption" }] },
          { num: "", sign: "+", parts: [{ text: "hello" }] },
        ],
      },
    });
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
      source: "c1",
    });
    expect(chatPrompt(call({ ...ask, several: true }), inbox)).toEqual({
      question: "Which?",
      header: "Scope",
      inTerminal: true,
      source: "c1",
    });
  });

  test("Inbox's own words when the conversation is not open or knows nothing of the request", () => {
    expect(chatPrompt(undefined, { message: "Push now?", title: "claude" })).toEqual({
      question: "Push now?",
    });
    expect(chatPrompt([], { title: "claude" })).toEqual({ question: "claude" });
  });

  test("an agy screen-detected permission entry renders the canonical command card with all options and escape (SIGO-1036)", () => {
    const blockedAt = Date.parse("2026-12-17T10:00:00Z");
    const agyEntries: ConversationEntry[] = [
      { id: "agy-1-user", kind: "user", text: "create probe.txt", at: "2026-12-17T09:59:58Z" },
      {
        id: "agy-permission-1",
        kind: "permission",
        toolUseId: "agy-permission-1",
        question: "Run this command?",
        command: "touch probe.txt",
        options: [
          { key: "1", text: "Yes, run command" },
          {
            key: "2",
            text: "Yes, and always allow in this conversation for commands that start with 'touch'",
          },
          {
            key: "3",
            text: "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)",
          },
          { key: "4", text: "No, cancel" },
        ],
        escape: "Cancel",
        at: "2026-12-17T10:00:00Z",
      },
    ];
    const prompt = chatPrompt(agyEntries, { message: null, title: "agy", blockedAt });
    expect(prompt).toEqual({
      question: "Run this command?",
      options: [
        { key: "1", text: "Yes, run command" },
        {
          key: "2",
          text: "Yes, and always allow in this conversation for commands that start with 'touch'",
        },
        {
          key: "3",
          text: "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)",
        },
        { key: "4", text: "No, cancel" },
        { key: "esc", text: "Cancel" },
      ],
      tool: {
        id: "agy-permission-1:command",
        kind: "command",
        label: "touch probe.txt",
        defaultExpanded: true,
        block: {
          label: "Command",
          lines: [{ parts: [{ text: "$ ", tone: "comment" }, { text: "touch probe.txt" }] }],
        },
      },
      source: "agy-permission-1",
    });
    expect(chatPromptKeys(prompt, "4")).toEqual(["4"]);
    expect(chatPromptKeys(prompt, "esc")).toEqual(["esc"]);
  });
});

describe("chatAsked", () => {
  // Codex 0.177's async question as its adapter reports it: each option answered with Shift+Left, then its number.
  const ask: ConversationAsk = {
    question: "Which day?",
    options: [
      { label: "Today", keys: ["shift+left", "1"] },
      { label: "Tomorrow", keys: ["shift+left", "2"] },
    ],
  };
  const asked: ConversationEntry[] = [
    { id: "u1", kind: "user", text: "check the logs" },
    { id: "call_q1", kind: "assistant", text: "Which day?\n- Today\n- Tomorrow", ask },
    { id: "t1", kind: "tool_call", toolUseId: "x1", tool: "command", name: "exec", text: "ls" },
  ];

  test("is the newest message's question, with the keys its adapter chose, while the agent works", () => {
    const prompt = chatAsked(asked, true);
    expect(prompt).toEqual({
      question: "Which day?",
      options: [
        { key: "1", keys: ["shift+left", "1"], text: "Today" },
        { key: "2", keys: ["shift+left", "2"], text: "Tomorrow" },
        { key: "3", text: "Other reply…", opensTerminal: true },
      ],
      asked: "call_q1",
    });
    // The card's keycap picks the option; the option says what goes to the terminal.
    expect(prompt && chatPromptKeys(prompt, "2")).toEqual(["shift+left", "2"]);
  });

  test("closes when the turn ends, the user writes (the answer is a user message), or the conversation moves on", () => {
    expect(chatAsked(asked, false)).toBeUndefined();
    expect(chatAsked([...asked, { id: "u2", kind: "user", text: "Today" }], true)).toBeUndefined();
    const moved = { id: "n1", kind: "new_conversation", text: "" } as const;
    expect(chatAsked([...asked, moved], true)).toBeUndefined();
    expect(chatAsked([{ id: "u1", kind: "user", text: "go" }], true)).toBeUndefined();
  });

  test("several questions only offer the way to the terminal", () => {
    const several: ConversationEntry[] = [
      { id: "call_q1", kind: "assistant", text: "Which day?", ask: { ...ask, several: true } },
    ];
    expect(chatAsked(several, true)).toEqual({
      question: "Which day?",
      inTerminal: true,
      asked: "call_q1",
    });
  });
});

describe("promptIdentity", () => {
  const permission = {
    question: "Run this command?",
    command: "rm -rf build",
    options: [{ key: "1", text: "Yes" }],
  };
  const identity = (change: Partial<typeof permission>, blockedAt = 1) =>
    promptIdentity(
      chatPrompt(undefined, { title: "agy", blockedAt, permission: { ...permission, ...change } }),
    );

  test("the question, its command and its options tell one question from another", () => {
    expect(identity({})).toBe(identity({}, 2));
    const others = [
      identity({ question: "Run it?" }),
      identity({ command: "rm -rf /" }),
      identity({ options: [{ key: "1", text: "Always" }] }),
    ];
    expect(new Set([identity({}), ...others]).size).toBe(4);
  });

  test("the same words asked again are another question", () => {
    const again = entries.map((entry) => (entry.id === "p1" ? { ...entry, id: "p2" } : entry));
    const inbox = { message: "Allow Write hello.txt?", title: "claude" };
    expect(promptIdentity(chatPrompt(again, inbox))).not.toBe(
      promptIdentity(chatPrompt(entries, inbox)),
    );
  });

  test("a question read from a screen has one name on every device and on the computer", () => {
    const screen = {
      question: "Run this command?",
      command: 'echo "hi"\nls',
      options: [{ key: "1", text: "Yes" }],
      escape: "Cancel",
    };
    // The same example as in crates/sigo-conversations/src/rpc/channel.rs.
    const name =
      '[["$ echo \\"hi\\"","  ls"],"Run this command?",[{"key":"1","text":"Yes"},{"key":"esc","text":"Cancel"}],null]';
    expect(promptIdentity(chatPrompt(undefined, { title: "agy", permission: screen }))).toBe(name);
    const inChat = (id: string) =>
      promptIdentity(
        chatPrompt([{ id, kind: "permission", toolUseId: id, ...screen }], {
          title: "agy",
          message: screen.question,
        }),
      );
    expect(inChat("screen-permission-1")).toBe(name);
    expect(inChat("screen-permission-7")).toBe(name);
  });

  test("Inbox's own words name no question", () => {
    expect(promptIdentity(chatPrompt([], { message: "Push now?", title: "x" }))).toBeUndefined();
  });
});

describe("chatPromptKeys", () => {
  test("an option without keys of its own, and a bare key, are the key alone", () => {
    expect(chatPromptKeys({ question: "Which?", options: [{ key: "1", text: "A" }] }, "1")).toEqual(
      ["1"],
    );
    expect(chatPromptKeys({ question: "Proceed?" }, "enter")).toEqual(["enter"]);
  });
});

describe("several questions (decision 0141)", () => {
  const ask: ConversationAsk = {
    header: "Place",
    question: "Where?",
    options: [{ label: "Here" }, { label: "There" }],
    several: true,
    questions: [
      { header: "Place", question: "Where?", options: [{ label: "Here" }, { label: "There" }] },
      {
        question: "Which parts?",
        options: [{ label: "A" }, { label: "B" }, { label: "C" }],
        multiple: true,
      },
    ],
    start: ["shift+left"],
    next: ["enter"],
    submit: ["enter"],
  };
  const asked: ConversationEntry[] = [
    {
      id: "t1",
      kind: "tool_call",
      toolUseId: "tc1",
      tool: "other",
      name: "AskUserQuestion",
      text: "Where?",
      ask,
    },
  ];

  test("puts each question on the card with its own options, and the keys around them", () => {
    const prompt = chatPrompt(asked, { title: "claude" });
    expect(prompt.inTerminal).toBeUndefined();
    expect(
      prompt.questions?.map((question) => question.options.map((option) => option.key)),
    ).toEqual([
      ["1", "2", "3"],
      ["1", "2", "3", "4"],
    ]);
    expect(prompt.questions?.[1]).toMatchObject({ question: "Which parts?", multiple: true });
    expect(prompt.questions?.[0]?.options.at(-1)).toMatchObject({
      text: "Other reply…",
      opensTerminal: true,
    });
  });

  test("answers with start, each question's picks in listed order, next after a multiple choice, then submit", () => {
    const prompt = chatPrompt(asked, { title: "claude" });
    expect(chatAnswerKeys(prompt, [["2"], ["3", "1"]])).toEqual([
      "shift+left",
      "2",
      "1",
      "3",
      "enter",
      "enter",
    ]);
  });

  test("leaves several questions to the terminal when the adapter names no way to answer them", () => {
    const { questions: _questions, ...old } = ask;
    const prompt = chatPrompt([{ ...asked[0], ask: old }], {
      title: "claude",
    });
    expect(prompt).toMatchObject({ question: "Where?", inTerminal: true });
    expect(prompt.options).toBeUndefined();
  });

  test("sends options past the ninth, which have no digit, to the terminal", () => {
    const many: ConversationAsk = {
      question: "Pick",
      options: Array.from({ length: 10 }, (_, index) => ({ label: `o${index + 1}` })),
    };
    const prompt = chatPrompt(
      [
        {
          id: "t1",
          kind: "tool_call",
          toolUseId: "tc1",
          tool: "other",
          name: "q",
          text: "Pick",
          ask: many,
        },
      ],
      { title: "codex" },
    );
    expect(prompt.options?.[8]?.opensTerminal).toBeUndefined();
    expect(prompt.options?.[9]).toMatchObject({ key: "10", opensTerminal: true });
  });
});
