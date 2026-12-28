import { expect, test } from "vitest";

import {
  buildNewBotCreateRequest,
  buildOpeningAssistantMessage,
  countRules,
  createDefaultBotGuardrails,
  DEFAULT_NEW_BOT_AVATAR,
  DEFAULT_NEW_BOT_NAME,
  formatBotCreatedNotice,
  isBotFirstMessageState,
  MAX_BOT_DOCUMENT_CHARS,
  type BotConversationItem,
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
      seq: 1,
      code: "created",
      text: "Just created · running on MacBook Pro",
      createdAt: 1000,
    },
    {
      kind: "assistant_message",
      id: "a1",
      botId: "bot_1",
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
          id: "u1",
          botId: "bot_1",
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
