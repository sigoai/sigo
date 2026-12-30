import { describe, expect, test } from "vitest";

import {
  applyBotConversationEvent,
  botConversationContent,
  initialBotConversationsState,
} from "./index.ts";

describe("@sigo/bots/headless conversation reducer", () => {
  test("applies reply parts and bot_deleted stream events cleanly", () => {
    let state = initialBotConversationsState();
    state = applyBotConversationEvent(state, "bot_abc", {
      kind: "part_started",
      revision: 1,
      botId: "bot_abc",
      conversationId: "main_abc",
      turnId: "turn_1",
      startedAt: 42,
      part: { kind: "text", id: "reply", text: "" },
    });
    state = applyBotConversationEvent(state, "bot_abc", {
      kind: "part_delta",
      revision: 2,
      botId: "bot_abc",
      conversationId: "main_abc",
      turnId: "turn_1",
      partId: "reply",
      offset: 0,
      delta: "Working...",
    });
    expect(botConversationContent(state, "main_abc").activeTurn?.parts).toEqual([
      { kind: "text", id: "reply", text: "Working..." },
    ]);

    state = applyBotConversationEvent(state, "bot_abc", {
      kind: "bot_deleted",
      revision: 3,
      botId: "bot_abc",
    });
    expect(state.deleted).toBe(true);
    expect(botConversationContent(state, "main_abc").activeTurn).toBeNull();
  });
});
