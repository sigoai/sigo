import { describe, expect, test } from "vitest";

import { applyBotConversationEvent, initialBotConversationViewState } from "./index.ts";

describe("@sigo/bots/headless conversation reducer", () => {
  test("applies turn_delta and bot_deleted stream events cleanly", () => {
    let state = initialBotConversationViewState();
    state = applyBotConversationEvent(state, "bot_abc", {
      kind: "turn_delta",
      revision: 1,
      botId: "bot_abc",
      turnId: "turn_1",
      text: "Working...",
    });
    expect(state.activeTurn?.partialText).toBe("Working...");

    state = applyBotConversationEvent(state, "bot_abc", {
      kind: "bot_deleted",
      revision: 2,
      botId: "bot_abc",
    });
    expect(state.deleted).toBe(true);
    expect(state.activeTurn).toBeNull();
  });
});
