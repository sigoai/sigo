// Shared chat pattern test harness: host rendering, testID lookup, text flattening, and a message fixture.
import type { ChatTerminal } from "@sigo/conversations/client";
import { ChatRefusalCode, ChatRefusalSchema, createProto } from "@sigo/daemon-protocol";
import { act, type ReactElement } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { expect, vi } from "vitest";

import type { AttachWay } from "../ui/patterns/chat-thread/ChatField.tsx";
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

/** Whether anything on the screen has this testID. */
export function shows(renderer: Root, testID: string): boolean {
  return renderer.container.queryAll((element) => element.props.testID === testID).length > 0;
}

/** Gives the text of the open card its size on the screen, and all of it when nothing is said. */
export function drawText(renderer: Root, { shown, whole } = { shown: 100, whole: 100 }): void {
  const { onLayout, onContentSizeChange } = byTestID(renderer, "card-reading").props;
  act(() => {
    (onLayout as (event: object) => void)({ nativeEvent: { layout: { height: shown } } });
    (onContentSizeChange as (width: number, height: number) => void)(320, whole);
  });
}

export function scrollText(renderer: Root, y: number): void {
  const { onScroll } = byTestID(renderer, "card-reading").props;
  act(() => (onScroll as (event: object) => void)({ nativeEvent: { contentOffset: { y } } }));
}

/** Chooses where a picture or file comes from, in the menu of the plus. */
export async function attach(renderer: Root, way: AttachWay): Promise<void> {
  const { onAction } = byTestID(renderer, "chat-field-attach").props;
  await act(async () => {
    (onAction as (way: AttachWay) => void)(way);
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });
}

/** Presses the one control with this label. */
export async function press(renderer: Root, label: string): Promise<void> {
  const [control, ...others] = renderer.container.queryAll(
    (element) =>
      typeof element.props.onPress === "function" &&
      (element.props.accessibilityLabel ?? textOf(element)) === label,
  );
  expect(others).toEqual([]);
  if (!control) throw new Error(`No control says "${label}".`);
  expect(control.props.disabled ?? false).toBe(false);
  await act(async () => {
    (control.props.onPress as () => void)();
    // A call to the computer and its answer go through a few promises.
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });
}

export const refusal = (text: string, code: ChatRefusalCode = ChatRefusalCode.BUSY, draft = "") =>
  createProto(ChatRefusalSchema, { code, text, draft });

/** A terminal's chat whose computer takes everything. */
export function fakeChat() {
  const calls = {
    send: vi.fn<ChatTerminal["send"]>(async () => undefined),
    answer: vi.fn<ChatTerminal["answer"]>(async () => undefined),
    press: vi.fn<ChatTerminal["press"]>(async () => undefined),
    stop: vi.fn<ChatTerminal["stop"]>(async () => undefined),
    set: vi.fn<ChatTerminal["set"]>(async () => undefined),
    retry: vi.fn<ChatTerminal["retry"]>(),
    loadOlder: vi.fn<ChatTerminal["loadOlder"]>(async () => undefined),
    readDetail: vi.fn<ChatTerminal["readDetail"]>(async () => undefined),
    readCommands: vi.fn<ChatTerminal["readCommands"]>(async () => ({
      status: "listed",
      commands: [],
    })),
    readChoices: vi.fn<ChatTerminal["readChoices"]>(async () => ({
      choices: [],
      moreCommand: "",
      refusal: undefined,
    })),
  };
  return { ...calls, chat: calls as unknown as ChatTerminal };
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
