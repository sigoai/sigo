import { expect, it } from "vitest";

import type { ConversationState } from "../client.ts";
import { projectConversationDisplay } from "../offline-display.ts";

const state: Extract<ConversationState, { status: "open" }> = {
  status: "open",
  conversationId: "example",
  entries: Array.from({ length: 120 }, (_, index) => ({
    id: `message-${index}`,
    kind: index % 2 ? "assistant" : "user",
    text: `Body of message ${index}`,
  })),
};

it("keeps Web conversation snapshots metadata-only", () => {
  expect(projectConversationDisplay(state.conversationId, state.entries, "metadata")).toEqual({
    conversationId: "example",
    count: 120,
    entries: [],
  });
});

it("keeps the latest 100 display messages in conversation order", () => {
  const snapshot = projectConversationDisplay(state.conversationId, state.entries, "text");
  expect(snapshot.entries).toHaveLength(100);
  expect(snapshot.entries[0]?.id).toBe("message-20");
  expect(snapshot.entries.at(-1)?.text).toBe("Body of message 119");
});
