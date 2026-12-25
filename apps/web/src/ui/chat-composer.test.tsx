import { ChatRefusalCode } from "@sigo/daemon-protocol";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createChatDrafts, type ChatDraftSlot } from "./chat-drafts.ts";
import type { FakeChatScript, FakeStatus } from "./testing/fake-chat.ts";
import { box, paste, png, press, showChatComposer, write } from "./testing/show-chat-composer.tsx";

const SETTING = { id: "model", name: "Model", value: "Opus 5.6" };
const idle: FakeStatus = { phase: { case: "idle", value: {} }, settings: [SETTING] };
const working: FakeStatus = {
  phase: { case: "working", value: { line: "Running pnpm check" } },
  settings: [SETTING],
};

let draftSlot: ChatDraftSlot;
beforeEach(() => {
  draftSlot = createChatDrafts().slot("c1");
  // jsdom has neither.
  URL.createObjectURL = () => "blob:sigo-test";
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

const show = (script: FakeChatScript) => showChatComposer(script, draftSlot);

test("`@` finds files, and Esc closes the list without stopping the agent", async () => {
  const { sent } = show({ status: working });
  await screen.findByRole("button", { name: "Stop Claude Code" });
  write("Look at @a");
  await screen.findByRole("listbox", { name: "Files matching a" });
  press("Escape");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(sent("Stop")).toEqual([]);
  write("Look at @ab");
  expect(screen.queryByRole("listbox")).toBeNull();
  press("Escape");
  await waitFor(() => expect(sent("Stop")).toHaveLength(1));
});

test("a setting lists the agent's own choices, shows the pick at once, and says why it was refused", async () => {
  let refuse: (reply: unknown) => void = () => undefined;
  const { sent } = show({
    status: idle,
    replies: {
      ReadChoices: () => ({
        choices: [
          { id: "1", label: "Opus 5.6", current: true },
          { id: "2", label: "Sonnet 5.6" },
        ],
      }),
      Set: () => new Promise((resolve) => (refuse = resolve)),
    },
  });
  fireEvent.keyDown(await screen.findByRole("button", { name: "Model: Opus 5.6" }), {
    key: "Enter",
  });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Sonnet 5.6" }));
  expect(await screen.findByRole("button", { name: "Model: Sonnet 5.6" })).toBeInTheDocument();
  await waitFor(() => expect(sent("Set")).toMatchObject([{ setting: "model", choice: "2" }]));
  refuse({ refusal: { code: ChatRefusalCode.NOT_CONFIRMED, text: "Claude Code kept Opus 5.6." } });
  expect(await screen.findByText("Claude Code kept Opus 5.6.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Model: Opus 5.6" })).toBeInTheDocument();
});

test("Tab takes the agent's suggestion", async () => {
  show({ status: { phase: { case: "idle", value: { suggestion: "Run the tests" } } } });
  await screen.findByPlaceholderText("Run the tests");
  press("Tab");
  expect(box()).toHaveValue("Run the tests");
});

test("a new conversation shows the agent's own example, which Tab does not take", async () => {
  const example = 'Try "fix lint errors"';
  show({ status: { phase: { case: "notStarted", value: { example } } } });
  await screen.findByPlaceholderText(example);
  expect(box()).toHaveAccessibleName("Message Claude Code");
  press("Tab");
  expect(box()).toHaveValue("");
});

test("a message waits for its images, and both come back when it does not go in", async () => {
  let upload: (reply: unknown) => void = () => undefined;
  const { sent } = show({
    status: idle,
    replies: {
      PutImage: () => new Promise((resolve) => (upload = resolve)),
      Send: () => ({ refusal: { code: ChatRefusalCode.NOT_SENT, text: "Not sent." } }),
    },
  });
  paste([png()]);
  write("Look at this");
  press("Enter");
  expect(await screen.findByText(/It is sent when that is done/)).toBeInTheDocument();
  expect(sent("Send")).toEqual([]);
  upload({ path: "/tmp/shot.png" });
  await waitFor(() =>
    expect(sent("Send")).toMatchObject([{ text: "Look at this", images: ["/tmp/shot.png"] }]),
  );
  expect(await screen.findByText("Not sent.")).toBeInTheDocument();
  expect(box()).toHaveValue("Look at this");
  expect(screen.getByRole("button", { name: /Remove/ })).toBeInTheDocument();
});

test("the draft outlives the composer; a long paste stands in it as one label", async () => {
  const lines = Array.from({ length: 40 }, (_, line) => `line ${line}`).join("\n");
  const first = show({ status: idle });
  fireEvent.paste(box(), { clipboardData: { files: [], getData: () => lines } });
  const label = (box() as HTMLTextAreaElement).value;
  expect(label).not.toContain("line 7");
  cleanup();
  expect(first.sent("Send")).toEqual([]);

  const { sent } = show({ status: idle });
  expect(box()).toHaveValue(label);
  press("Enter");
  await waitFor(() => expect(sent("Send")).toMatchObject([{ text: lines }]));
});
