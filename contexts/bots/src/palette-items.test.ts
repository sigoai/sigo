import { describe, expect, it } from "vitest";

import { botConversationPaletteItems, OPEN_BOT_CONVERSATION_COMMAND } from "./contract.ts";

const bot = (overrides: { id: string; name: string; lastMessagePreview: string }) => ({
  environmentId: "env-mac",
  ...overrides,
});

describe("Bot conversation Palette items (SIGO-739)", () => {
  it("finds a Bot conversation by its latest message and names the Bot and computer", () => {
    const [item] = botConversationPaletteItems({
      computer: "MacBook",
      offline: false,
      bots: [bot({ id: "bot-ava", name: "Ava", lastMessagePreview: "Deploy finished" })],
    });
    expect(item).toEqual({
      ref: { kind: "bot-conversation", environmentId: "env-mac", botId: "bot-ava" },
      title: "Deploy finished",
      subtitle: "Ava · MacBook",
      searchTerms: ["Ava"],
      primaryCommand: OPEN_BOT_CONVERSATION_COMMAND,
      enterable: false,
    });
  });

  it("marks an offline computer's conversations and skips conversations with no messages", () => {
    const items = botConversationPaletteItems({
      computer: "MacBook",
      offline: true,
      bots: [
        bot({ id: "bot-ava", name: "Ava", lastMessagePreview: "Waiting for review" }),
        bot({ id: "bot-new", name: "Nova", lastMessagePreview: " " }),
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      subtitle: "Ava · MacBook · Offline",
      accessories: { offline: true },
    });
  });
});
