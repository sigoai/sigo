import type {
  ConversationSendOutcome,
  ConversationsClient,
  ConversationState,
} from "@sigo/conversations/client";
import type { InboxEntry, TerminalInbox } from "@sigo/terminals/contract";
import { act, type ReactElement } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { afterEach, expect, test, vi } from "vitest";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { EnvironmentError } from "./environment/connection.ts";
import { PageHeaderSlotProvider, type PageHeaderPatch } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { publishInto } from "./page-header/testing.ts";
import { hasChatSource, TerminalChat } from "./terminal-chat.tsx";
import { terminalDrafts } from "./terminal-drafts.ts";

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };
const other = { environmentId: "env", coreId: "core", terminalId: "t2" };
const defaultDraftTarget = {
  serviceOrigin: "https://chat-default.test",
  environmentId: "env",
  reference,
};

afterEach(() => {
  terminalDrafts.clearAll();
});

const fake = vi.hoisted(() => ({
  state: { status: "loading" } as ConversationState,
  os: "android",
  attachmentChoice: 0,
  pick: vi.fn(),
  listeners: new Set<() => void>(),
  send: vi.fn(async (): Promise<ConversationSendOutcome> => "sent"),
  inbox: undefined as TerminalInbox | undefined,
  preview: vi.fn(async () => ({ status: "current", tail: ["Advance?", "  1. Yes"], agent: null })),
  reply: vi.fn(async () => ({ status: "sent" })),
  agentWorking: vi.fn(),
  stop: vi.fn(async (): Promise<string> => "not_stopped"),
  answer: vi.fn(async (): Promise<string> => "sent"),
  commands: vi.fn(async () => [{ name: "compact", description: "Compact the conversation" }]),
  upload: vi.fn(async (): Promise<{ path: string } | string> => ({ path: "'/tmp/sigo-chat.png'" })),
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return fake.os;
    },
  },
  ActionSheetIOS: {
    showActionSheetWithOptions: (_: unknown, choose: (choice: number) => void) =>
      choose(fake.attachmentChoice),
  },
  Modal: "Modal",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
}));
vi.mock("expo-image-picker", () => ({ launchImageLibraryAsync: fake.pick }));
vi.mock("expo-clipboard", () => ({ getImageAsync: vi.fn() }));
vi.mock("./ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  ChatThread: "ChatThread",
}));
vi.mock("./inbox/inbox-screen.tsx", () => ({ useNow: () => 1_000 }));
vi.mock("./conversations-channel.ts", () => {
  const client = {
    watch: (_reference: unknown, listener: () => void) => {
      fake.listeners.add(listener);
      return () => fake.listeners.delete(listener);
    },
    getState: () => fake.state,
    agentWorking: fake.agentWorking,
    send: fake.send,
    uploadImage: fake.upload,
    stop: fake.stop,
    answer: fake.answer,
    commands: fake.commands,
    loadOlder: vi.fn(),
    retry: vi.fn(),
  } as unknown as ConversationsClient;
  return { conversationsClientFor: () => client };
});
vi.mock("./files-channel.ts", () => ({ filesClientFor: () => ({}) }));
// The system paste button is native; Chat only needs the operation it starts.
vi.mock("./terminal-system-paste.tsx", () => ({ TerminalSystemPaste: "TerminalSystemPaste" }));
vi.mock("react-native-quick-base64", () => ({
  fromByteArray: (data: Uint8Array) => Buffer.from(data).toString("base64"),
  toByteArray: (data: string) => Uint8Array.from(Buffer.from(data, "base64")),
}));
vi.mock("./environment-api.ts", () => ({
  subscribeInbox: async function* () {
    if (fake.inbox) yield fake.inbox;
    await new Promise(() => undefined);
  },
  previewInboxRequest: fake.preview,
  replyInboxRequest: fake.reply,
}));

function entry(at: typeof reference, fields: Partial<InboxEntry>): InboxEntry {
  return {
    reference: at,
    createdAt: 1,
    group: "attention",
    state: "needs_you",
    title: "claude",
    agent: "claude-code",
    kind: "question",
    message: "Advance to done?",
    progress: null,
    since: 400,
    turn: 3,
    parent: null,
    cwd: null,
    request: { reference: at, createdAt: 1, turn: 3, blockedAt: 400 },
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...fields,
  };
}

function setState(state: ConversationState) {
  fake.state = state;
  for (const listener of fake.listeners) listener();
}

async function render(node: ReactElement): Promise<Root> {
  const renderer = createRoot({ textComponentTypes: ["Text", "Callout", "Button"] });
  await act(async () => renderer.render(node));
  return renderer;
}

const thread = (renderer: Root): TestInstance =>
  renderer.container.queryAll((node) => node.type === "ChatThread")[0] as TestInstance;

function screen() {
  return render(
    <TerminalChat
      environment={{} as EnvironmentConnection}
      reference={reference}
      draftTarget={defaultDraftTarget}
      active
      onTerminal={vi.fn()}
      onInbox={vi.fn()}
    />,
  );
}

test("declares the Terminal native bar description to the stack host while mounted (SIGO-661)", async () => {
  const published: (PageHeaderPatch | undefined)[] = [];
  const header: PageHeader = {
    title: "claude",
    contentBehindBar: false,
    titleView: "Chat · sigo · MacBook",
  };
  const renderer = await render(
    <PageHeaderSlotProvider slots={publishInto(published)}>
      <TerminalChat
        environment={{} as EnvironmentConnection}
        reference={reference}
        draftTarget={defaultDraftTarget}
        active
        pageHeader={header}
        onTerminal={vi.fn()}
        onInbox={vi.fn()}
      />
    </PageHeaderSlotProvider>,
  );
  expect(published.at(-1)).toBe(header);
  await act(async () => renderer.unmount());
  // Unmounting (switching to the terminal view or popping) hands the bar back to the host's fallback.
  expect(published.at(-1)).toBeUndefined();
});

test("agent-reported Claude Code and Codex always have a Chat source", () => {
  expect(hasChatSource({ key: "claude", name: "Claude Code", agent: true })).toBe(true);
  expect(hasChatSource({ key: "claude", name: "Claude Code", agent: false })).toBe(false);
  expect(hasChatSource({ key: "codex", name: "Codex", agent: true })).toBe(true);
  expect(hasChatSource(undefined)).toBe(false);
});

test("Antigravity has a Chat source whether hand-typed or launched from Create menu", () => {
  const antigravity = { key: "antigravity", name: "Antigravity", agent: true };
  expect(hasChatSource(antigravity)).toBe(true);
  expect(hasChatSource({ ...antigravity, agent: false })).toBe(false);
});

test("draws the conversation, its request card from the Inbox, and answers through Quick reply", async () => {
  fake.inbox = {
    entries: [entry(reference, {}), entry(other, {})],
    fallback: null,
  };
  const renderer = await screen();
  expect(thread(renderer).props.status).toBe("loading");

  await act(async () =>
    setState({
      status: "open",
      conversationId: "c1",
      entries: [{ kind: "user", id: "u1", text: "ship it", at: "2026-12-10T10:00:00Z" }],
      older: "available",
    }),
  );
  const props = thread(renderer).props;
  expect(props.status).toBe("open");
  expect(props.entries).toContainEqual(expect.objectContaining({ kind: "user", text: "ship it" }));
  // Bare keys: the card shows the terminal's last lines, read once per request (as on Web).
  expect(props.request).toEqual({
    question: "Advance to done?",
    tail: ["Advance?", "  1. Yes"],
    waitedSince: 400,
    now: 1_000,
    others: 1,
  });
  expect(props.onLoadOlder).toBeTypeOf("function");

  expect(fake.preview).toHaveBeenCalledOnce();

  await act(async () => props.onKey("1"));
  // Quick reply checks the request is still current before it sends.
  expect(fake.preview).toHaveBeenCalledTimes(2);
  expect(fake.reply).toHaveBeenCalledWith(
    expect.anything(),
    entry(reference, {}).request,
    { kind: "key", key: "1" },
    expect.any(AbortSignal),
    undefined,
    undefined,
  );
});

test("names the terminal's own agent in the composer by its product name", async () => {
  fake.inbox = { entries: [entry(reference, { agent: "antigravity" })], fallback: null };
  const renderer = await screen();
  expect(thread(renderer).props.agentName).toBe("Antigravity");
  fake.inbox = { entries: [entry(reference, { agent: "claude-code" })], fallback: null };
  const again = await screen();
  expect(thread(again).props.agentName).toBe("Claude Code");
});

test("a permission request brings its options and the tool it asks about", async () => {
  const question = "Allow Write hello.txt?";
  fake.inbox = {
    entries: [entry(reference, { agent: "antigravity", kind: "permission", message: question })],
    fallback: null,
  };
  const renderer = await screen();
  await act(async () =>
    setState({
      status: "open",
      conversationId: "c1",
      entries: [
        {
          kind: "tool_call",
          id: "t1",
          toolUseId: "tc1",
          tool: "edit",
          name: "write_file",
          text: "hello.txt",
        },
        {
          kind: "permission",
          id: "p1",
          toolUseId: "tc1",
          question,
          options: [
            { key: "1", text: "Allow" },
            { key: "2", text: "Deny" },
          ],
          hunks: [{ oldStart: 0, newStart: 1, lines: ["+hello"] }],
          added: 1,
          removed: 0,
        },
      ],
    }),
  );
  expect(thread(renderer).props.request).toMatchObject({
    question,
    options: [
      { key: "1", text: "Allow" },
      { key: "2", text: "Deny" },
    ],
    tool: { kind: "edit", summary: "hello.txt", defaultExpanded: true },
  });
});

test("a message that did not go out explains why and goes back into the composer", async () => {
  fake.inbox = undefined;
  setState({
    status: "open",
    conversationId: "c1",
    entries: [],
  });
  fake.send.mockResolvedValueOnce("blocked");
  const renderer = await screen();
  let outcome: boolean | undefined;
  await act(async () => {
    outcome = await thread(renderer).props.onSend("hello");
  });
  expect(outcome).toBe(false);
  const notice = renderer.container.queryAll((node) => node.type === "Callout")[0];
  expect(notice?.props.children).toBe("The agent is waiting on a request. Answer it first.");
});

test("an unavailable conversation says why and keeps the terminal a tap away", async () => {
  setState({ status: "unavailable", reason: "unsupported_agent_version" });
  const renderer = await screen();
  expect(thread(renderer).props).toMatchObject({
    status: "unavailable",
    statusDetail:
      "This version of the agent is not supported by this version of Sigo. The terminal view still works.",
  });
});

const notice = (renderer: Root) =>
  renderer.container.queryAll((node) => node.type === "Callout")[0]?.props.children;

test("offers @ files and the system paste button once Chat is open; a pasted image goes before the message (SIGO-501)", async () => {
  fake.state = { status: "open", conversationId: "c1", entries: [] };
  const renderer = await screen();
  expect(thread(renderer).props.searchFiles).toBeTypeOf("function");
  let upload: Promise<string | undefined> | undefined;
  const paste = thread(renderer).props.attach(
    (next: Promise<string | undefined>) => (upload = next),
  );
  const operation = paste.props.onStart();
  await act(() => operation.complete({ kind: "image", type: "image/png", data: "iVBORw==" }));
  await expect(upload).resolves.toBe("'/tmp/sigo-chat.png'");
  expect(fake.upload).toHaveBeenCalledWith(
    reference,
    { type: "image/png", bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]) },
    expect.any(AbortSignal),
  );

  // An empty clipboard or a refused upload says why and adds nothing.
  const empty = thread(renderer).props.attach(
    (next: Promise<string | undefined>) => (upload = next),
  );
  await act(() => empty.props.onStart().complete({ kind: "empty" }));
  await expect(upload).resolves.toBeUndefined();
  expect(notice(renderer)).toBe("Nothing to paste from the clipboard.");
  fake.upload.mockResolvedValueOnce("forbidden");
  const refused = thread(renderer).props.attach(
    (next: Promise<string | undefined>) => (upload = next),
  );
  await act(() =>
    refused.props.onStart().complete({ kind: "image", type: "image/png", data: "iVBORw==" }),
  );
  await expect(upload).resolves.toBeUndefined();
  expect(notice(renderer)).toBe("This device can view this terminal but not type into it.");
});

test("iOS keeps selected photos outside the text and restores them when sending fails", async () => {
  fake.os = "ios";
  fake.state = { status: "open", conversationId: "c1", entries: [] };
  fake.pick.mockResolvedValueOnce({
    canceled: false,
    assets: [
      { uri: "file:///first.jpg", base64: "/9j/" },
      { uri: "file:///second.jpg", base64: "/9j/" },
    ],
  });
  fake.upload.mockResolvedValueOnce({ path: "'/tmp/first.jpg'" });
  fake.upload.mockResolvedValueOnce({ path: "'/tmp/second.jpg'" });
  const renderer = await screen();
  try {
    await act(async () => thread(renderer).props.onAttach());
    const photos = thread(renderer).props.images;
    expect(photos.items.map((item: { status: string }) => item.status)).toEqual(["ready", "ready"]);
    expect(thread(renderer).props.draft).toBe("");
    fake.send.mockResolvedValueOnce("blocked");
    await act(async () => thread(renderer).props.onSend("Compare"));
    expect(fake.send).toHaveBeenLastCalledWith(
      reference,
      "'/tmp/first.jpg' '/tmp/second.jpg' Compare",
    );
    expect(thread(renderer).props.images.items).toHaveLength(2);
    act(() => photos.onRemove(photos.items[0].id));
    fake.send.mockResolvedValueOnce("sent");
    await act(async () => thread(renderer).props.onSend(""));
    expect(fake.send).toHaveBeenLastCalledWith(reference, "'/tmp/second.jpg'");
    expect(thread(renderer).props.images.items).toHaveLength(0);
  } finally {
    fake.os = "android";
  }
});

test("offers Stop only while the agent works; when core saw no stop it says so and offers the terminal (SIGO-511)", async () => {
  fake.state = { status: "open", conversationId: "c1", entries: [] };
  fake.inbox = {
    entries: [entry(reference, { state: "in_progress", kind: null, message: null, request: null })],
    fallback: null,
  };
  const onTerminal = vi.fn();
  const renderer = await render(
    <TerminalChat
      environment={{} as EnvironmentConnection}
      reference={reference}
      draftTarget={defaultDraftTarget}
      active
      onTerminal={onTerminal}
      onInbox={vi.fn()}
    />,
  );
  await vi.waitFor(() => expect(thread(renderer).props.onStop).toBeTypeOf("function"));
  await act(() => thread(renderer).props.onStop());
  expect(fake.stop).toHaveBeenCalledWith(reference);
  const callout = renderer.container.queryAll((node) => node.type === "Callout")[0];
  expect(callout?.props.children).toBe("Stop didn't take effect: the agent is still working.");
  act(() => callout?.props.action.onPress());
  expect(onTerminal).toHaveBeenCalled();
  fake.inbox = undefined;
});

test("a question the agent did not stop for is answered through the conversation while it works (decision 0131)", async () => {
  fake.state = {
    status: "open",
    conversationId: "c1",
    entries: [
      { kind: "user", id: "u1", text: "pick a color" },
      {
        kind: "assistant",
        id: "call_q1",
        text: "Which color?",
        ask: {
          question: "Which color?",
          options: [
            { label: "Red", keys: ["shift+left", "1"] },
            { label: "Green", keys: ["shift+left", "2"] },
          ],
        },
      },
    ],
  };
  fake.inbox = {
    entries: [entry(reference, { state: "in_progress", kind: null, message: null, request: null })],
    fallback: null,
  };
  const renderer = await screen();
  await vi.waitFor(() =>
    expect(thread(renderer).props.request).toMatchObject({ question: "Which color?" }),
  );
  expect(thread(renderer).props.request.options).toMatchObject([
    { key: "1", text: "Red" },
    { key: "2", text: "Green" },
    { key: "3", text: "Other reply…", opensTerminal: true },
  ]);
  await act(async () => thread(renderer).props.onKey("2"));
  expect(fake.answer).toHaveBeenCalledWith(reference, "call_q1", ["shift+left", "2"]);
  expect(fake.reply).not.toHaveBeenCalled();
  expect(thread(renderer).props.request).toBeUndefined();
  fake.inbox = undefined;
});

test("offers slash commands without agent settings on mobile", async () => {
  const config = [
    {
      id: "model",
      name: "Model",
      value: "default",
      choices: [{ value: "default", name: "Default" }],
    },
  ];
  fake.state = { status: "notStarted", config };
  const renderer = await screen();
  expect(thread(renderer).props.settings).toBeUndefined();
  expect(thread(renderer).props.onSetting).toBeUndefined();

  await act(async () => setState({ status: "open", conversationId: "c1", entries: [], config }));
  expect(thread(renderer).props.settings).toBeUndefined();
  expect(thread(renderer).props.onSetting).toBeUndefined();
  await expect(thread(renderer).props.listCommands()).resolves.toEqual([
    { name: "compact", description: "Compact the conversation" },
  ]);
});

test("preserves Chat draft per terminal across unmount/remount, keeps Terminal view draft separate, and clears on send or access abort (SIGO-613)", async () => {
  terminalDrafts.clearAll();
  const controller = new AbortController();
  const envConnection = {
    access: {
      scope: { origin: "https://chat-drafts.test", environmentId: "env" },
      signal: controller.signal,
    },
  } as EnvironmentConnection;
  const firstTarget = {
    serviceOrigin: "https://chat-drafts.test",
    environmentId: "env",
    reference,
  };
  const secondTarget = {
    serviceOrigin: "https://chat-drafts.test",
    environmentId: "env",
    reference: other,
  };
  fake.state = { status: "open", conversationId: "c1", entries: [] };

  try {
    // Terminal view holds an independent draft for the same terminal.
    terminalDrafts.set(firstTarget, "terminal", "ls -la");

    const firstMount = await render(
      <TerminalChat
        environment={envConnection}
        reference={reference}
        draftTarget={firstTarget}
        active
        onTerminal={vi.fn()}
        onInbox={vi.fn()}
      />,
    );
    expect(thread(firstMount).props.draft).toBe("");
    act(() => thread(firstMount).props.onDraftChange("check the migration"));
    expect(thread(firstMount).props.draft).toBe("check the migration");
    expect(terminalDrafts.get(firstTarget, "terminal")).toBe("ls -la");

    // Unmount first terminal and open a second terminal.
    act(() => firstMount.unmount());
    const secondMount = await render(
      <TerminalChat
        environment={envConnection}
        reference={other}
        draftTarget={secondTarget}
        active
        onTerminal={vi.fn()}
        onInbox={vi.fn()}
      />,
    );
    expect(thread(secondMount).props.draft).toBe("");
    act(() => thread(secondMount).props.onDraftChange("other terminal draft"));
    act(() => secondMount.unmount());

    // Remount first terminal: its Chat draft is preserved intact.
    const remounted = await render(
      <TerminalChat
        environment={envConnection}
        reference={reference}
        draftTarget={firstTarget}
        active
        onTerminal={vi.fn()}
        onInbox={vi.fn()}
      />,
    );
    expect(thread(remounted).props.draft).toBe("check the migration");
    expect(terminalDrafts.get(firstTarget, "terminal")).toBe("ls -la");

    // Confirmed send clears the Chat draft (leaving the Terminal view draft untouched).
    fake.send.mockResolvedValueOnce("sent");
    act(() => thread(remounted).props.onDraftChange(""));
    await act(async () => {
      expect(await thread(remounted).props.onSend("check the migration")).toBe(true);
    });
    expect(thread(remounted).props.draft).toBe("");
    expect(terminalDrafts.get(firstTarget, "chat")).toBe("");
    expect(terminalDrafts.get(firstTarget, "terminal")).toBe("ls -la");

    // Aborting the environment access signal clears the Chat draft and blocks late writes.
    act(() => thread(remounted).props.onDraftChange("sensitive draft"));
    expect(thread(remounted).props.draft).toBe("sensitive draft");
    act(() => controller.abort());
    expect(thread(remounted).props.draft).toBe("");
    act(() => thread(remounted).props.onDraftChange("late write after abort"));
    expect(thread(remounted).props.draft).toBe("");
    act(() => remounted.unmount());
  } finally {
    terminalDrafts.clearAll();
  }
});

test("shows Needs-the-terminal callout with reason, triggers detour callback, and clears on ready (SIGO-1035)", async () => {
  const onTerminal = vi.fn();
  const onNeedsTerminalOpen = vi.fn();
  const renderer = await render(
    <TerminalChat
      environment={{} as EnvironmentConnection}
      reference={reference}
      draftTarget={defaultDraftTarget}
      active
      onTerminal={onTerminal}
      onNeedsTerminalOpen={onNeedsTerminalOpen}
      onInbox={vi.fn()}
    />,
  );
  await act(async () =>
    setState({
      status: "open",
      conversationId: "c-needs",
      entries: [{ kind: "user", id: "u1", text: "still visible" }],
      needsTerminal: { reason: "trust_dialog" },
    }),
  );
  const callout = renderer.container.queryAll(
    (node) => node.type === "Callout" && node.props.testID === "chat-needs-terminal",
  )[0];
  expect(callout).toBeDefined();
  expect(callout?.props.title).toBe("Needs the terminal");
  expect(String(callout?.props.children)).toMatch(/trust this folder/i);
  expect(callout?.props.action?.label).toBe("Open in terminal");

  act(() => callout?.props.action.onPress());
  expect(onNeedsTerminalOpen).toHaveBeenCalledOnce();
  expect(onTerminal).not.toHaveBeenCalled();

  await act(async () =>
    setState({
      status: "open",
      conversationId: "c-needs",
      entries: [{ kind: "user", id: "u1", text: "still visible" }],
    }),
  );
  const cleared = renderer.container.queryAll(
    (node) => node.type === "Callout" && node.props.testID === "chat-needs-terminal",
  );
  expect(cleared).toHaveLength(0);
  await act(async () => renderer.unmount());
});

test("renders agy screen permission card on Mobile, sends exact digit/esc keys, and explains view-only refusal (SIGO-1036)", async () => {
  const blockedAt = Date.parse("2026-12-17T10:00:00Z");
  const agyInbox = entry(reference, {
    agent: "antigravity",
    title: "agy",
    message: null,
    since: blockedAt,
    request: { reference, createdAt: 1, turn: 2, blockedAt },
  });
  fake.inbox = { entries: [agyInbox], fallback: null };
  fake.preview.mockClear();
  fake.reply.mockClear();
  fake.reply.mockResolvedValue({ status: "sent" });

  const renderer = await screen();
  await act(async () =>
    setState({
      status: "open",
      conversationId: "agy-conv-1",
      entries: [
        {
          kind: "permission",
          id: "screen-permission-1",
          toolUseId: "screen-permission-1",
          question: "Run this command?",
          command: "touch probe.txt",
          options: [
            { key: "1", text: "Yes, run command" },
            {
              key: "2",
              text: "Yes, and always allow in this conversation for commands that start with 'touch'",
            },
            {
              key: "3",
              text: "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)",
            },
            { key: "4", text: "No, cancel" },
          ],
          escape: "Cancel",
          at: "2026-12-17T10:00:00Z",
        },
      ],
    }),
  );

  const props = thread(renderer).props;
  expect(props.request).toMatchObject({
    question: "Run this command?",
    tool: { kind: "command", label: "touch probe.txt", defaultExpanded: true },
    options: [
      { key: "1", text: "Yes, run command" },
      {
        key: "2",
        text: "Yes, and always allow in this conversation for commands that start with 'touch'",
      },
      {
        key: "3",
        text: "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)",
      },
      { key: "4", text: "No, cancel" },
      { key: "esc", text: "Cancel" },
    ],
  });

  await act(async () => props.onKey("4"));
  expect(fake.reply).toHaveBeenCalledWith(
    expect.anything(),
    agyInbox.request,
    { kind: "key", key: "4" },
    expect.any(AbortSignal),
    undefined,
    expect.stringContaining('"Run this command?"'),
  );

  await act(async () => props.onKey("esc"));
  expect(fake.reply).toHaveBeenCalledWith(
    expect.anything(),
    agyInbox.request,
    { kind: "key", key: "esc" },
    expect.any(AbortSignal),
    undefined,
    expect.stringContaining('"Run this command?"'),
  );

  // View-only refusal surfaces a clear reason on Mobile without warning about unknown delivery.
  fake.reply.mockRejectedValueOnce(new EnvironmentError(403, "control_denied"));
  await act(async () => props.onKey("1"));
  expect(notice(renderer)).toBe("This device can view this terminal but not type into it.");

  await act(async () => renderer.unmount());
});

test("shows draft confirmation modal on has_draft with Replace and send and Open terminal actions (SIGO-1037)", async () => {
  fake.state = { status: "open", conversationId: "c-draft", entries: [] };
  const onTerminal = vi.fn();
  const renderer = await render(
    <TerminalChat
      environment={{} as EnvironmentConnection}
      reference={reference}
      draftTarget={defaultDraftTarget}
      active
      onTerminal={onTerminal}
      onInbox={vi.fn()}
    />,
  );

  // 1. Open terminal cancels send (keeps Chat composer draft) and switches to Terminal.
  fake.send.mockResolvedValueOnce({
    ok: false,
    reason: "has_draft",
    draft: "half typed on computer",
  });
  let openTerminalOutcome: boolean | undefined;
  let sendPromise: Promise<boolean>;
  await act(async () => {
    sendPromise = thread(renderer).props.onSend("chat message");
    await Promise.resolve();
  });
  const draftText = renderer.container.queryAll(
    (node) => node.props.testID === "chat-draft-guard-text",
  )[0];
  expect(draftText?.props.children).toBe("half typed on computer");

  const openBtn = renderer.container.queryAll(
    (node) => node.props.testID === "chat-draft-guard-open-terminal",
  )[0];
  expect(openBtn?.props.children).toBe("Open terminal");
  await act(async () => {
    openBtn?.props.onPress();
    openTerminalOutcome = await sendPromise!;
  });
  expect(openTerminalOutcome).toBe(false);
  expect(onTerminal).toHaveBeenCalledOnce();
  expect(
    renderer.container.queryAll((node) => node.props.testID === "chat-draft-guard-dialog"),
  ).toHaveLength(0);

  // 2. Replace and send retries with { replaceDraft: true } and resolves true.
  fake.send.mockResolvedValueOnce({
    ok: false,
    reason: "has_draft",
    draft: "half typed on computer",
  });
  fake.send.mockResolvedValueOnce("sent");
  let replaceOutcome: boolean | undefined;
  await act(async () => {
    sendPromise = thread(renderer).props.onSend("chat message");
    await Promise.resolve();
  });
  const replaceBtn = renderer.container.queryAll(
    (node) => node.props.testID === "chat-draft-guard-replace",
  )[0];
  expect(replaceBtn?.props.children).toBe("Replace and send");
  await act(async () => {
    replaceBtn?.props.onPress();
    replaceOutcome = await sendPromise!;
  });
  expect(replaceOutcome).toBe(true);
  expect(fake.send).toHaveBeenLastCalledWith(reference, "chat message", { replaceDraft: true });
  expect(
    renderer.container.queryAll((node) => node.props.testID === "chat-draft-guard-dialog"),
  ).toHaveLength(0);
  await act(async () => renderer.unmount());
});

test("a dropped connection keeps the conversation, says it is not live, and takes no message", async () => {
  fake.inbox = {
    entries: [entry(reference, { state: "in_progress", request: null })],
    fallback: null,
  };
  const renderer = await screen();
  const open: ConversationState = {
    status: "open",
    conversationId: "c1",
    entries: [{ kind: "user", id: "u1", text: "ship it" }],
    older: "available",
  };
  const offlineNote = () =>
    renderer.container.queryAll((node) => node.props.testID === "chat-offline-snapshot");
  await act(async () => setState(open));
  expect(offlineNote()).toHaveLength(0);
  expect(thread(renderer).props.onStop).toBeTypeOf("function");
  expect(fake.agentWorking).toHaveBeenLastCalledWith(reference, true);

  await act(async () => setState({ ...open, offline: true }));
  expect(offlineNote()).toHaveLength(1);
  const { props } = thread(renderer);
  expect(props.entries).toContainEqual(expect.objectContaining({ text: "ship it" }));
  // The thread draws no message field over an offline snapshot.
  expect(props.offlineSnapshot).toBe(true);
  const { onStop, onLoadOlder, listCommands, readImage, attach } = props;
  expect([onStop, onLoadOlder, listCommands, readImage, attach]).toEqual(Array(5).fill(undefined));

  await act(async () => setState(open));
  expect(offlineNote()).toHaveLength(0);
  expect(thread(renderer).props.offlineSnapshot).toBe(false);
});
