// Shared chat pattern test harness: host rendering, testID lookup, text flattening, and a message fixture.
import { act, type ReactElement } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { expect } from "vitest";

import type { ChatMessageView } from "../ui/patterns/chat/chatTypes.ts";

export const NOW = new Date("2026-11-24T12:00:00+08:00").getTime();

export function render(node: ReactElement): Root {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

export function byTestID(renderer: Root, testID: string): TestInstance {
  const matches = renderer.container.queryAll((element) => element.props.testID === testID);
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

export function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

export function messageView(overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: "m1",
    seq: 1,
    author: { kind: "human", id: "u1" },
    content: [
      { type: "text", text: [{ kind: "paragraph", inlines: [{ kind: "text", text: "你好" }] }] },
    ],
    replyTo: null,
    reactions: [],
    status: "sent",
    edited: false,
    removed: null,
    underReview: null,
    createdAt: "2026-11-24T09:00:00+08:00",
    ...overrides,
  };
}
