import { useChat } from "@sigo/conversations/headless";
import { ChatCommandKind, ChatCommandSource, ChatRefusalCode } from "@sigo/daemon-protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ChatComposer } from "./chat-composer.tsx";
import { createChatDrafts, type ChatDraftSlot } from "./chat-drafts.ts";
import { fakeChat, type FakeChatScript, type FakeStatus } from "./testing/fake-chat.ts";

const { COMMAND, SKILL } = ChatCommandKind;
const { BUILTIN, PROJECT } = ChatCommandSource;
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

function show(script: FakeChatScript) {
  const fake = fakeChat(script);
  function Shown() {
    const { state } = useChat(fake.chat, 100);
    return (
      <ChatComposer
        chat={fake.chat}
        agentName="Claude Code"
        status={state?.status}
        target={{ kind: "message" }}
        top={undefined}
        draftSlot={draftSlot}
        searchFiles={async (query) => [{ mention: `src/${query}.ts`, name: "a.ts", dir: "src" }]}
        onBlank={() => undefined}
      />
    );
  }
  render(<Shown />);
  const sent = (method: string) =>
    fake.calls.filter((call) => call.method === method).map(({ input }) => input);
  return { ...fake, sent };
}

const box = () => screen.getByRole("textbox", { name: "Message Claude Code" });
const write = (value: string) =>
  fireEvent.change(box(), { target: { value, selectionStart: value.length } });
const press = (key: string) => fireEvent.keyDown(box(), { key });
// jsdom's File cannot read its bytes.
const png = () =>
  Object.assign(new File(["x"], "shot.png", { type: "image/png" }), {
    arrayBuffer: async () => new ArrayBuffer(1),
  });
const paste = (files: readonly File[]) =>
  fireEvent.paste(box(), { clipboardData: { files, getData: () => "" } });

test("the agent's commands open on `/`: one without words runs, one that takes words is completed", async () => {
  const { sent } = show({
    status: idle,
    replies: {
      ReadCommands: () => ({
        commands: [
          { name: "/model", description: "Choose a model", kind: COMMAND, source: BUILTIN },
          {
            name: "/compact",
            description: "Compact",
            hint: "[instructions]",
            kind: COMMAND,
            source: BUILTIN,
          },
        ],
      }),
    },
  });
  write("/");
  const list = await screen.findByRole("listbox", { name: "Commands" });
  expect(within(list).getAllByRole("option")).toHaveLength(2);
  write("/comp");
  press("Enter");
  expect(box()).toHaveValue("/compact ");
  expect(sent("Send")).toEqual([]);
  write("/mo");
  press("Enter");
  await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/model" }]));
  expect(box()).toHaveValue("");
});

test("a skill never runs by itself, nor an entry of a computer that does not say what it is", async () => {
  const { sent } = show({
    status: idle,
    replies: {
      ReadCommands: () => ({
        commands: [
          { name: "/design", description: "Draw", kind: SKILL, source: PROJECT },
          { name: "/model", description: "Choose a model" },
          { name: "$review", description: "Review", kind: SKILL, source: PROJECT },
        ],
      }),
    },
  });
  for (const [typed, taken] of [
    ["/de", "/design "],
    ["/mo", "/model "],
    ["then $re", "then $review "],
  ] as const) {
    write(typed);
    await screen.findByRole("listbox");
    press("Enter");
    expect(box()).toHaveValue(taken);
  }
  expect(sent("Send")).toEqual([]);
});

test("without a list of commands there is no menu, and the message goes out as it is written", async () => {
  const { sent } = show({
    status: idle,
    replies: { ReadCommands: () => ({ problem: { reason: 1, text: "It took too long." } }) },
  });
  write("/model");
  await waitFor(() => expect(sent("ReadCommands")).toHaveLength(1));
  expect(screen.queryByRole("listbox")).toBeNull();
  press("Enter");
  await waitFor(() => expect(sent("Send")).toMatchObject([{ text: "/model" }]));
});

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
