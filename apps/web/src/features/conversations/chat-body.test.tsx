import type { ConversationSendOutcome, ConversationState } from "@sigo/conversations/client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { createChatDrafts, type ChatNotice } from "../../ui/index.ts";
import { ChatBody } from "./chat-body.tsx";
import type { ChatAgentActions } from "./use-terminal-chat.ts";

const OPEN: ConversationState = { status: "open", conversationId: "c1", entries: [] };

function agentWith(actions: Partial<ChatAgentActions>): ChatAgentActions {
  return {
    send: vi.fn(async () => "sent" as const),
    stop: vi.fn(async () => "stopped" as const),
    answer: vi.fn(async () => "sent" as const),
    handsBack: false,
    uploadImage: vi.fn(async () => ({ path: "'/tmp/a.png'" })),
    commands: vi.fn(async () => []),
    setConfig: vi.fn(async () => "set" as const),
    loadOlder: vi.fn(),
    ...actions,
  };
}

function show({
  state = OPEN,
  actions = {},
  working = false,
}: {
  state?: ConversationState;
  actions?: Partial<ChatAgentActions>;
  working?: boolean;
} = {}) {
  const agent = agentWith(actions);
  const onTerminal = vi.fn();
  const onNeedsTerminal = vi.fn();
  const draftSlot = createChatDrafts().slot("t1");
  function Body() {
    const [notice, setNotice] = useState<ChatNotice>();
    return (
      <ChatBody
        state={state}
        request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
        activity={working ? { detail: "14 s" } : undefined}
        agent={agent}
        detailed={false}
        onDetailed={vi.fn()}
        agentName="Claude Code"
        agentApp="claude-code"
        where={undefined}
        usage={undefined}
        draftSlot={draftSlot}
        notice={notice}
        onNotice={setNotice}
        onTerminal={onTerminal}
        onNeedsTerminal={onNeedsTerminal}
        onRetry={vi.fn()}
      />
    );
  }
  render(<Body />);
  return { agent, onTerminal, onNeedsTerminal };
}

beforeEach(() => {
  // jsdom has no object URLs.
  URL.createObjectURL = () => "blob:thumbnail";
  URL.revokeObjectURL = () => undefined;
});

const field = () => screen.getByRole("textbox", { name: "Message Claude Code" });

function type(text: string) {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.keyDown(field(), { key: "Enter" });
}

test("shows the conversation and types a message into the terminal once", async () => {
  const { agent } = show({
    state: {
      ...OPEN,
      entries: [
        { id: "u1", kind: "user", text: "Add a retry" },
        { id: "a1", kind: "assistant", text: "Done, with **backoff**." },
      ],
    },
  });
  expect(screen.getByText("Add a retry")).toBeVisible();
  expect(screen.getByText("backoff").tagName).toBe("STRONG");
  type("  ship it  ");
  await waitFor(() => expect(field()).toHaveValue(""));
  expect(agent.send).toHaveBeenCalledExactlyOnceWith("ship it");
});

test("a message nobody can confirm goes back into the field and points at the terminal", async () => {
  const send = vi
    .fn<ChatAgentActions["send"]>()
    .mockResolvedValueOnce("unknown")
    .mockResolvedValueOnce("sent");
  const { onTerminal } = show({ actions: { send } });
  type("ship it");
  const notice = await screen.findByRole("alert");
  expect(notice).toHaveTextContent("Your message may not have arrived");
  expect(notice).toHaveTextContent("Check the terminal before you send it again.");
  expect(field()).toHaveValue("ship it");
  expect(send).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
  expect(onTerminal).toHaveBeenCalledOnce();

  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("a refused message says why, and Dismiss puts the notice away", async () => {
  show({ actions: { send: vi.fn(async () => "forbidden" as const) } });
  type("ship it");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This device can view this terminal but not type into it.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("unsent text in the terminal is only replaced when the user says so", async () => {
  const send = vi
    .fn<ChatAgentActions["send"]>()
    .mockResolvedValueOnce({ reason: "has_draft", draft: "half a command" } as Exclude<
      ConversationSendOutcome,
      string
    >)
    .mockResolvedValueOnce("sent");
  show({ actions: { send } });
  type("ship it");
  expect(await screen.findByText("half a command")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Replace and send" }));
  await waitFor(() => expect(send).toHaveBeenLastCalledWith("ship it", { replaceDraft: true }));
});

test("an image that did not upload keeps the message and says why", async () => {
  const { agent } = show({ actions: { uploadImage: vi.fn(async () => "failed" as const) } });
  const image = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
  image.arrayBuffer ??= async () => new ArrayBuffer(1);
  fireEvent.paste(field(), { clipboardData: { files: [image] } });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The image did not upload. Try again.",
  );
  expect(agent.send).not.toHaveBeenCalled();
});

test("a failed Stop says so while the agent still works", async () => {
  show({ working: true, actions: { stop: vi.fn(async () => "not_stopped" as const) } });
  fireEvent.click(screen.getByRole("button", { name: /^Stop/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Stop did not take effect");
});

test("a prompt only the terminal can show offers the terminal", () => {
  const { onNeedsTerminal } = show({
    state: { ...OPEN, needsTerminal: { reason: "trust_dialog" } } as ConversationState,
  });
  fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
  expect(onNeedsTerminal).toHaveBeenCalledOnce();
});

test("a conversation that cannot be shown says why and has no message field", () => {
  show({ state: { status: "unavailable", reason: "transcript_not_found" } });
  expect(screen.getByRole("status")).toHaveTextContent("transcript was not found");
  expect(screen.queryByRole("textbox")).toBeNull();
});
