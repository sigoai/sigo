import { ChatChoiceSchema, createProto } from "@sigo/daemon-protocol";
import { act } from "react";
import type { Root } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { chatState, chatStatus, STATUSES } from "../../../dev/gallery/chat-states.ts";
import { FIXED_NOW } from "../../../dev/gallery/fixtures.ts";
import { fakeChat, press, refusal, render, textOf } from "../../../test/chat-harness.ts";
import { ChatSettingsSheet } from "./ChatSettingsSheet.tsx";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("../../infra/sheet/SheetScrollView.tsx", () => ({ SheetScrollView: "ScrollView" }));
vi.mock("../sheet-header/SheetHeader.tsx", () => ({ SheetHeader: "SheetHeader" }));

const title = (renderer: Root) =>
  renderer.container.queryAll(({ type }) => type === "SheetHeader")[0]?.props.title;

function open(status = STATUSES.settings) {
  const fake = fakeChat();
  const onClose = vi.fn();
  const renderer = render(
    <ChatSettingsSheet chat={fake.chat} state={chatState({ status })} onClose={onClose} />,
  );
  return { ...fake, renderer, onClose };
}

beforeEach(() => void vi.useFakeTimers({ now: FIXED_NOW }));
afterEach(() => void vi.useRealTimers());

it("lists the agent's settings for this conversation, a change that waits first, and its limits", () => {
  const { renderer } = open();
  expect(title(renderer)).toBe("Claude Code");
  const text = textOf(renderer.container);
  expect(text).toContain("ModelOpus 5.6EffortMediumOnly for this conversation.");
  expect(text).toContain("Updated 2 min ago");
  expect(text).not.toContain("Changes when");
});

it("says that a change waits for the turn while the agent works", () => {
  const { settings } = STATUSES.settings;
  const { renderer } = open(chatStatus({ phase: STATUSES.working.phase, settings }));
  expect(textOf(renderer.container)).toContain(
    "Only for this conversation. Changes when Claude Code is done with this turn.",
  );
});

it("sets a choice, and stays with the reason when it was refused", async () => {
  const { renderer, readChoices, set, send, onClose } = open();
  const choice = (id: string, label: string, current = false) =>
    createProto(ChatChoiceSchema, { id, label, current });
  readChoices.mockResolvedValue({
    choices: [choice("opus", "Opus 5.6", true), choice("sonnet", "Sonnet")],
    moreCommand: "/model",
    refusal: undefined,
  });
  await press(renderer, "Model, Opus 5.6");
  expect(readChoices).toHaveBeenCalledWith("model");
  expect(title(renderer)).toBe("Model");
  set.mockResolvedValueOnce(refusal("Not changed. MacBook Pro did not reply."));
  await press(renderer, "Sonnet");
  expect(set).toHaveBeenCalledWith("model", "sonnet");
  expect(textOf(renderer.container)).toContain("Not changed. MacBook Pro did not reply.");
  await press(renderer, "Sonnet");
  expect(title(renderer)).toBe("Claude Code");

  // The agent's own list opens in the chat, as its screen.
  await press(renderer, "Model, Opus 5.6");
  await press(renderer, "More models");
  expect(send).toHaveBeenCalledWith({ text: "/model" });
  expect(onClose).toHaveBeenCalledOnce();
  act(() => renderer.unmount());
});
