import { expect, test } from "vitest";

import {
  botActivityEntrySchema,
  botConversationItemSchema,
  botDecisionCardViewSchema,
  botNow,
  botReplyPartSchema,
  botStepTime,
  buildNewBotCreateRequest,
  buildOpeningAssistantMessage,
  botPurpose,
  countRules,
  decisionCardLine,
  createDefaultBotGuardrails,
  DEFAULT_NEW_BOT_AVATAR,
  DEFAULT_NEW_BOT_NAME,
  formatBotCreatedNotice,
  isAnswered,
  isBotFirstMessageState,
  MAX_BOT_DOCUMENT_CHARS,
  memoryLines,
  toldActivity,
  type BotConversationItem,
  type BotDocument,
  type MemoryReceipt,
} from "./contract.ts";
import { createDefaultBotResponder } from "./testing/index.ts";

test("first-message contract: created notice, defaults of a new Bot, and state detection", () => {
  expect(formatBotCreatedNotice("local", "MacBook Pro")).toBe(
    "Just created · running on MacBook Pro",
  );
  expect(formatBotCreatedNotice("local", "   ")).toBe("Just created · running on this computer");
  expect(formatBotCreatedNotice("cloud", "MacBook Pro")).toBe(
    "Just created · running on the cloud computer",
  );
  expect(buildOpeningAssistantMessage("Nova")).toBe(
    "I am Nova. What should I take on? Pick a starter, or just tell me in your own words.",
  );
  expect(MAX_BOT_DOCUMENT_CHARS).toBe(256_000);
  expect(DEFAULT_NEW_BOT_NAME).toBe("Nova");
  expect(DEFAULT_NEW_BOT_AVATAR).toEqual({ seed: 5, tone: 5 });
  const builtDefault = buildNewBotCreateRequest({
    name: "  Nova  ",
    avatar: DEFAULT_NEW_BOT_AVATAR,
    runtime: "local",
  });
  expect(builtDefault).toEqual({
    name: "Nova",
    preset: "blank",
    avatar: { seed: 5, tone: 5 },
    responsibility: "",
    runtime: "local",
    agentDriver: "claude-code",
  });
  expect("imports" in builtDefault).toBe(false);
  expect(
    buildNewBotCreateRequest({
      name: "Shipper",
      avatar: { seed: 2, tone: 3 },
      runtime: "cloud",
      agentDriver: "codex",
    }),
  ).toEqual({
    name: "Shipper",
    preset: "blank",
    avatar: { seed: 2, tone: 3 },
    responsibility: "",
    runtime: "cloud",
    agentDriver: "codex",
  });

  const baseItems: BotConversationItem[] = [
    {
      kind: "system_notice",
      id: "n1",
      botId: "bot_1",
      conversationId: "bot_1",
      seq: 1,
      code: "created",
      text: "Just created · running on MacBook Pro",
      createdAt: 1000,
    },
    {
      kind: "assistant_message",
      id: "a1",
      botId: "bot_1",
      conversationId: "bot_1",
      seq: 2,
      turnId: "t1",
      parts: [
        {
          id: "reply",
          kind: "text",
          text: "I am Nova. What should I take on? Pick a starter, or just tell me in your own words.",
        },
      ],
      createdAt: 1000,
    },
  ];
  expect(isBotFirstMessageState({ items: baseItems })).toBe(true);
  expect(
    isBotFirstMessageState({
      items: [
        ...baseItems,
        {
          kind: "decision_card",
          id: "d1",
          botId: "bot_1",
          conversationId: "bot_1",
          seq: 3,
          cardId: "card_connect",
          createdAt: 1001,
        },
      ],
    }),
  ).toBe(true);
  expect(isBotFirstMessageState({ items: baseItems, hasEarlierMessages: true })).toBe(false);
  expect(
    isBotFirstMessageState({
      items: baseItems,
      activeTurn: {
        turnId: "t2",
        parts: [],
        startedAt: 2000,
      },
    }),
  ).toBe(false);
  expect(
    isBotFirstMessageState({
      items: [
        ...baseItems,
        {
          kind: "user_message",
          source: { kind: "trusted_device" as const },
          id: "u1",
          botId: "bot_1",
          conversationId: "bot_1",
          seq: 3,
          turnId: "t2",
          text: "Take my Linear issues",
          steered: false,
          createdAt: 2000,
        },
      ],
    }),
  ).toBe(false);
  expect(isBotFirstMessageState({ items: baseItems.slice(1) })).toBe(false);
});

test("only the lines of a Bot's rules that say something are counted", () => {
  const rules = (content: string) => countRules([{ kind: "soul", content }]);
  expect(rules("# How I work\n\n- Ask before a merge\n- Never push to main\n---\n")).toBe(2);
  expect(rules("")).toBe(0);
  expect(countRules([{ kind: "memory", content: "- A note" }])).toBe(0);
});

test("what a Bot is for is the first line of its Rules, and not what every new Bot gets", () => {
  const purpose = (content: string) => botPurpose([{ kind: "soul", content }]);
  expect(purpose("# Iris\n\n- Checkout and payments in acme-app\n- Ask first\n")).toBe(
    "Checkout and payments in acme-app",
  );
  expect(purpose("1. \u53ea\u7ba1\u652f\u4ed8\n")).toBe("\u53ea\u7ba1\u652f\u4ed8");
  const guardrails =
    "## Default Guardrails\n\n- Merging to main requires explicit human approval.\n";
  expect(purpose(`# Nova\n\n${guardrails}`)).toBeUndefined();
  expect(purpose(`# Nova\n\n## Responsibility\n\nReview PRs\n\n${guardrails}`)).toBe("Review PRs");
  expect(purpose("")).toBeUndefined();
  expect(botPurpose([{ kind: "memory", content: "- Use pnpm" }])).toBeUndefined();
});

test("a turn says what it changed in Memory, and offers Undo while nothing changed it since", () => {
  const receipt = (id: string, over: Partial<MemoryReceipt>): MemoryReceipt => ({
    kind: "memory_receipt",
    id,
    createdAt: 1,
    ...over,
  });
  const added = receipt("a", { after: "Use pnpm, never npm" });
  const corrected = receipt("b", { before: "Release on Fridays", after: "Release on Thursdays" });
  const forgot = receipt("c", { before: "Ken is away until January 12" });
  const memory = (undoableChanges: string[], undoneChanges: string[]): BotDocument => ({
    kind: "memory",
    fileName: "MEMORY.md",
    content: "",
    updatedAt: 1,
    updatedBy: "bot",
    undoableChanges,
    undoneChanges,
  });
  expect(memoryLines([added, corrected, forgot], [memory(["a", "b"], ["c"])])).toEqual({
    kind: "each",
    lines: [
      { receipt: added, lead: "Remembered:", words: "Use pnpm, never npm", undoable: true },
      {
        receipt: corrected,
        lead: "Corrected:",
        old: "Release on Fridays",
        words: "Release on Thursdays",
        undoable: true,
      },
      { receipt: forgot, lead: "Undone:", words: "Ken is away until January 12", undoable: false },
    ],
  });
  expect(memoryLines([forgot], [])).toMatchObject({
    lines: [{ lead: "Forgot:", undoable: false }],
  });

  const five = ["1", "2", "3", "4", "5"].map((id) => receipt(id, { after: id }));
  expect(memoryLines(five, [])).toEqual({ kind: "many", text: "Remembered 5 things" });
  expect(memoryLines([...five.slice(2), forgot], [])).toEqual({
    kind: "many",
    text: "Changed 4 things",
  });
});

test("finished work tells what it changed in Memory by itself, and other steps only when they count", () => {
  const read = { kind: "tool_activity", id: "a", toolName: "read", summary: "Read", createdAt: 1 };
  const kept = {
    kind: "memory_receipt",
    id: "b",
    after: "Use pnpm",
    createdAt: 2,
  };
  const answered = { kind: "delegated_answer", id: "c", question: "Q", answer: "A", createdAt: 3 };
  const [readEntry, keptEntry, answeredEntry] = [read, kept, answered].map((entry) =>
    botActivityEntrySchema.parse(entry),
  );
  if (!readEntry || !keptEntry || !answeredEntry) throw new Error("No entries");
  expect(toldActivity([readEntry])).toEqual({ steps: [], remembered: [] });
  expect(toldActivity([readEntry, keptEntry])).toEqual({ steps: [], remembered: [kept] });
  expect(toldActivity([readEntry, keptEntry, answeredEntry])).toEqual({
    steps: [read, answered],
    remembered: [kept],
  });
});

test("the line about now says the words of the computer and never the name of a tool", () => {
  const now = (status: object) =>
    botNow([botReplyPartSchema.parse({ kind: "status", id: "status", ...status })]);
  expect(now({ status: "tool", step: "Looking at its Tasks", since: 7 })).toEqual({
    words: "Looking at its Tasks",
    since: 7,
  });
  expect(now({ status: "thinking", since: 9 })).toEqual({ words: "Thinking", since: 9 });
  // A computer from before says only how the tool is called.
  expect(now({ status: "tool", toolName: "bot_read_tasks" })?.words).toBe("Thinking");
  // The answer itself stands there.
  expect(now({ status: "writing" })).toBeUndefined();
});

test("half an answer from before a limit does not hide what the turn does when it goes on", () => {
  const half = botConversationItemSchema.parse({
    id: "half",
    botId: "iris",
    conversationId: "iris",
    seq: 2,
    createdAt: 8,
    kind: "assistant_message",
    turnId: "turn_1",
    parts: [{ kind: "text", id: "reply", text: "Half an" }],
  });
  expect(isAnswered([half], { turnId: "turn_1", startedAt: 5 })).toBe(true);
  expect(isAnswered([half], { turnId: "turn_1", startedAt: 9 })).toBe(false);
});

test("the time of a step is there from the fifth second", () => {
  const times = [4_999, 5_000, 80_500, 3_780_000].map(botStepTime);
  expect(times).toEqual([undefined, "5s", "1m 20s", "1h 3m"]);
});

test("the default guardrails are enabled and cannot be delegated", () => {
  const guardrails = createDefaultBotGuardrails();
  expect(guardrails.map(({ id }) => id)).toEqual(["merge_main", "signin_2fa"]);
  expect(guardrails.every(({ enabled, nonDelegable }) => enabled && nonDelegable)).toBe(true);
});

test("default responder issues bot_update_memory tool calls for remember requests", () => {
  const responder = createDefaultBotResponder();
  const step1 = responder({
    systemPrompt: "<soul>\n# Nova\n</soul>",
    messages: [{ role: "user", text: "Remember: always prefer vitest" }],
    toolNames: ["bot_update_memory", "bot_read_materials"],
  });
  if (step1.kind !== "tool_call") {
    throw new Error("Expected tool_call step");
  }
  expect(step1.name).toBe("bot_update_memory");
  expect(step1.args["entry"]).toBe("always prefer vitest");

  const step2 = responder({
    systemPrompt: "<soul>\n# Nova\n</soul>",
    messages: [
      { role: "user", text: "Remember: always prefer vitest" },
      { role: "toolResult", toolName: "bot_update_memory", text: "Updated MEMORY.md" },
    ],
    toolNames: ["bot_update_memory"],
  });
  expect(step2.kind).toBe("text");
});

test("a chat account stays visible on the owner's message and answer", () => {
  const source = { kind: "chat_account", label: "Direct chat" };
  const common = { id: "u1", botId: "bot_1", conversationId: "bot_1", createdAt: 1000 };
  const item = {
    ...common,
    kind: "user_message",
    seq: 1,
    turnId: "t1",
    text: "Tell me",
    quote: "Other words",
    source,
  };
  expect(botConversationItemSchema.parse(item)).toEqual(item);
  const card = botDecisionCardViewSchema.parse({
    ...common,
    kind: "question",
    status: "answered",
    version: 2,
    updatedAt: 2000,
    payload: {
      title: "Which?",
      prompt: "Choose",
      options: [],
      allowFreeText: true,
      answerableOn: "typing",
    },
    answer: { kind: "text", text: "This one", source },
    answeredBy: "Direct chat",
  });
  expect(card).toMatchObject({ payload: { answerableOn: "typing" }, answer: { source } });
  expect(decisionCardLine(card, "2m", "iPhone")?.note).toContain("via \u2068Direct chat\u2069");
});

test("an Outside proposal keeps its draft and origin on the owner's Question", () => {
  const card = {
    id: "card_1",
    botId: "bot_1",
    conversationId: "group_1",
    kind: "question",
    status: "pending",
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    origin: { conversationId: "group_1", title: "#eng", sourceLabel: "Telegram", speaker: "Mei" },
    payload: {
      title: "Fix login",
      prompt: "Proposed Task",
      answerableOn: "trusted_device",
      allowFreeText: false,
      options: [
        { key: "start", label: "Start" },
        { key: "decline", label: "Don't start" },
      ],
      proposal: { description: "Fix the redirect", checklist: ["Sign in twice"] },
    },
  };
  expect(botDecisionCardViewSchema.parse(card)).toEqual(card);
  expect(
    botDecisionCardViewSchema.safeParse({
      ...card,
      payload: { ...card.payload, answerableOn: "typing" },
    }).success,
  ).toBe(false);
});
