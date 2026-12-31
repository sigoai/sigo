import { ChatRefusalCode, DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import type { InboxEntry } from "@sigo/terminals/contract";
import * as Clipboard from "expo-clipboard";
import * as ImagePicker from "expo-image-picker";
import { act, type ComponentProps } from "react";
import { Alert } from "react-native";
import type { Root } from "test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { chatClientFor } from "./chat-client.ts";
import { sendFirstMessage } from "./compose/send-first-message.ts";
import { asking, CHAT_ROWS, IDLE, QUESTIONS, STATUSES } from "./dev/gallery/chat-states.ts";
import type { ComputerInbox } from "./inbox/account-inbox-feed.ts";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import { PageHeaderSlotProvider, type PageHeaderPatch } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { publishInto } from "./page-header/testing.ts";
import { hasChatSource, TerminalChat } from "./terminal-chat.tsx";
import { terminalDrafts } from "./terminal-drafts.ts";
import { forgetClosedPanes } from "./terminal-pane-input.ts";
import { chatComputer, chatFull, type ChatComputer } from "./test/chat-computer.ts";
import { attach, byTestID, press, render, shows, textOf } from "./test/chat-harness.ts";
import { NEW_CARD_MS } from "./ui/patterns/request-card/useChatAnswer.ts";

vi.mock("./ui/patterns/action-menu/ActionMenu.tsx", () => ({ ActionMenu: "ActionMenu" }));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Alert: { alert: vi.fn() },
  Image: "Image",
  Linking: { openURL: vi.fn() },
  Platform: { OS: "ios", Version: 26 },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {}, hairlineWidth: 0.5 },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
vi.mock("react-native-reanimated", async () =>
  (await import("./test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("./test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 20, left: 0 }),
}));
vi.mock("expo-clipboard", () => ({ getImageAsync: vi.fn() }));
vi.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: vi.fn(),
  launchCameraAsync: vi.fn(),
  requestCameraPermissionsAsync: vi.fn(),
}));
vi.mock("react-native-quick-base64", () => ({
  fromByteArray: (data: Uint8Array) => Buffer.from(data).toString("base64"),
  toByteArray: (data: string) => Uint8Array.from(Buffer.from(data, "base64")),
}));
vi.mock("./files-channel.ts", () => ({ filesClientFor: () => ({}) }));
// The Chat view itself is real: what this screen proves is a conversation from the computer to the person and back.
vi.mock("./ui/index.ts", async () => ({
  ChatThread: (await import("./ui/patterns/chat-thread/ChatThread.tsx")).ChatThread,
  ChoiceSheet: "ChoiceSheet",
  InitialTile: "InitialTile",
  initialTileTone: () => 0,
  Sheet: "Sheet",
  useSheet: () => ({ present: vi.fn(), confirm: vi.fn(), dismiss: vi.fn() }),
}));

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };
const other = { environmentId: "env", coreId: "core", terminalId: "t2" };
const serviceOrigin = "https://chat.test";

type Props = ComponentProps<typeof TerminalChat>;

const target = (at = reference) => ({ serviceOrigin, environmentId: "env", reference: at });

function screen(from: ChatComputer, props: Partial<Props> = {}) {
  return (
    <TerminalChat
      environment={from.environment}
      reference={reference}
      draftTarget={target(props.reference)}
      active
      tablet={false}
      now={Date.now()}
      cwd="/work/sigo"
      onHome={vi.fn()}
      {...props}
    />
  );
}

const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function open(from: ChatComputer, props: Partial<Props> = {}) {
  const renderer = render(screen(from, props));
  await settle(1);
  return renderer;
}

const input = (renderer: Root) => byTestID(renderer, "chat-field-input").props;
const type = (renderer: Root, text: string) => act(() => void input(renderer).onChangeText(text));

function entry(at: typeof reference, title: string): InboxEntry {
  return {
    reference: at,
    createdAt: 1,
    group: "attention",
    state: "needs_you",
    title,
    agent: "claude-code",
    kind: "question",
    message: "Deploy now?",
    progress: null,
    since: 400,
    turn: 3,
    parent: null,
    cwd: null,
    request: { reference: at, createdAt: 1, turn: 3, blockedAt: 400 },
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  accountInboxesStore.setState(
    [
      {
        computer: { id: "env", name: "MacBook Pro", online: true },
        connected: true,
        inbox: { entries: [entry(reference, "claude"), entry(other, "relay")], fallback: null },
      } as unknown as ComputerInbox,
    ],
    true,
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  terminalDrafts.clearAll();
  accountInboxesStore.setState([], true);
});

test("declares the Terminal native bar description to the stack host while mounted (SIGO-661)", async () => {
  const published: (PageHeaderPatch | undefined)[] = [];
  const header: PageHeader = {
    title: "claude",
    contentBehindBar: false,
    titleView: "Chat \u00b7 sigo \u00b7 MacBook",
  };
  const renderer = render(
    <PageHeaderSlotProvider slots={publishInto(published)}>
      {screen(chatComputer(), { pageHeader: header })}
    </PageHeaderSlotProvider>,
  );
  await settle();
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

// The title is the one `pnpm check` looks for (tooling/check/core-capabilities.mjs). The question comes from the
// conversation's own state now, and its answer goes back the same way.
test("draws the conversation, its request card from the Inbox, and answers through Quick reply", async () => {
  const mac = chatComputer(chatFull(asking(QUESTIONS.options)));
  const onOpen = vi.fn();
  const next = { name: "relay", question: "Deploy now?", left: 2, onOpen };
  const renderer = await open(mac, { next });
  expect(textOf(byTestID(renderer, "chat-messages"))).toContain("Wrap up SIGO-13");
  expect(textOf(byTestID(renderer, "request-card"))).toContain(
    "Mark the Android items as unverified and move on to done?",
  );
  await settle(NEW_CARD_MS);
  await press(renderer, "Mark as unverified");
  expect(mac.calls("Answer")).toEqual([
    {
      terminal: reference,
      requestId: "r1",
      answers: [{ questionId: "q1", optionIds: ["1"] }],
    },
  ]);
  // The card leaves at once, and what waits elsewhere takes its place.
  expect(shows(renderer, "request-card")).toBe(false);
  await settle(NEW_CARD_MS);
  await press(renderer, "Next, 2 left. relay: Deploy now?");
  expect(onOpen).toHaveBeenCalledOnce();
});

test("follows the conversation only while somebody can see it, and keeps the rows for the way back", async () => {
  const mac = chatComputer();
  const onViewing = vi.fn();
  const renderer = await open(mac, { onViewing });
  expect(mac.watching()).toEqual([30]);
  expect(onViewing).toHaveBeenLastCalledWith(true);

  act(() => renderer.render(screen(mac, { active: false, onViewing })));
  await settle();
  expect(mac.watching()).toEqual([]);
  expect(onViewing).toHaveBeenLastCalledWith(false);

  act(() => renderer.render(screen(mac, { onViewing })));
  expect(shows(renderer, "chat-loading")).toBe(false);
  expect(textOf(byTestID(renderer, "chat-messages"))).toContain("Wrap up SIGO-13");
  await settle();
  expect(mac.watching()).toEqual([30]);
  act(() => renderer.render(screen(mac, { tablet: true, onViewing })));
  await settle();
  expect(mac.watching()).toEqual([100]);
});

function firstMessage(mac: ChatComputer) {
  return sendFirstMessage({
    chat: chatClientFor(mac.environment).terminal(reference),
    drafts: terminalDrafts,
    target: target(),
    text: "Fix the test",
    pictures: [],
    agentName: "Claude Code",
    say: vi.fn(),
  });
}

test("the first message waits through a startup question for the agent's message field", async () => {
  const mac = chatComputer(chatFull(asking(QUESTIONS.options), []));
  const sent = firstMessage(mac);
  const renderer = await open(mac);
  expect(mac.calls("Send")).toEqual([]);
  expect(input(renderer).value).toBe("Fix the test");
  await mac.update(chatFull(STATUSES.notStarted, []));
  await sent;
  expect(mac.calls("Send")).toMatchObject([{ terminal: reference, text: "Fix the test" }]);
  expect(input(renderer).value).toBe("");
});

function showTerminals(...addresses: string[]) {
  forgetClosedPanes(
    { origin: serviceOrigin, environmentId: "env" },
    {
      environmentId: "env",
      name: "Mac",
      cores: [
        {
          coreId: "core",
          name: "",
          freshness: "fresh",
          terminals: addresses.map((terminalId) => ({
            terminalId,
            name: null,
            title: "",
            state: "live",
          })),
        },
      ],
    },
  );
}

test("the first message survives a directory from before the new terminal opened", async () => {
  const mac = chatComputer(chatFull(STATUSES.notStarted, []));
  const sent = firstMessage(mac);
  showTerminals();
  expect(terminalDrafts.get(target(), "chat")).toBe("Fix the test");
  await sent;
  expect(mac.calls("Send")).toMatchObject([{ terminal: reference, text: "Fix the test" }]);
});

test("a refused first message stays until the directory sees the terminal open and then close", async () => {
  const mac = chatComputer(chatFull(STATUSES.notStarted, []));
  mac.replies.Send = { refusal: { text: "Wait for the agent." } };
  await firstMessage(mac);
  showTerminals();
  expect(terminalDrafts.get(target(), "chat")).toBe("Fix the test");
  showTerminals(reference.terminalId);
  showTerminals();
  expect(terminalDrafts.get(target(), "chat")).toBe("");
});

test("the first message is still on disk until the computer replies", async () => {
  const mac = chatComputer(chatFull(STATUSES.notStarted, []));
  const reply = Promise.withResolvers<object>();
  mac.replies.Send = reply.promise;
  const sent = firstMessage(mac);
  await settle();
  expect(mac.calls("Send")).toHaveLength(1);
  act(() => terminalDrafts.clearAll());
  expect(terminalDrafts.get(target(), "chat")).toBe("Fix the test");
  reply.resolve({});
  await sent;
  expect(terminalDrafts.get(target(), "chat")).toBe("");
});

test("the first message cannot be sent twice or take a later draft with it", async () => {
  const mac = chatComputer(chatFull(STATUSES.notStarted, []));
  const reply = Promise.withResolvers<object>();
  mac.replies.Send = reply.promise;
  const sent = firstMessage(mac);
  const renderer = await open(mac);
  expect(mac.calls("Send")).toHaveLength(1);
  expect(byTestID(renderer, "chat-field-send").props.disabled).toBe(true);
  await mac.update(
    chatFull(
      IDLE,
      CHAT_ROWS.filter((row) => row.kind.case === "reply"),
    ),
  );
  expect(byTestID(renderer, "chat-field-send").props.disabled).toBe(true);
  type(renderer, "Now fix the build");
  await act(async () => {
    reply.resolve({});
    await sent;
  });
  expect(input(renderer).value).toBe("Now fix the build");
  expect(mac.calls("Send")).toHaveLength(1);
});

test("shows a sent message at once, until the conversation has it", async () => {
  const mac = chatComputer();
  const renderer = await open(mac);
  type(renderer, "Run tests");
  await press(renderer, "Send");
  const [sent] = mac.calls("Send");
  expect(sent).toMatchObject({ terminal: reference, text: "Run tests" });
  const shown = () => textOf(byTestID(renderer, "chat-messages")).split("Run tests").length - 1;
  expect(shown()).toBe(1);
  await mac.update(
    chatFull(IDLE, [
      ...CHAT_ROWS,
      { id: "mine", kind: { case: "you", value: { text: "Run tests", sendId: sent?.sendId } } },
    ]),
  );
  expect(shown()).toBe(1);
});

test("a message leaves the field at once, and comes back with the reason when it did not go in", async () => {
  const mac = chatComputer();
  const renderer = await open(mac);
  const reply = Promise.withResolvers<object>();
  mac.replies.Send = reply.promise;
  type(renderer, "Run tests");
  await press(renderer, "Send");
  expect(input(renderer).value).toBe("");
  const text = "Not sent. The agent is busy.";
  await act(async () => reply.resolve({ refusal: { code: ChatRefusalCode.NOT_SENT, text } }));
  expect(input(renderer).value).toBe("Run tests");
  expect(textOf(byTestID(renderer, "chat-problem"))).toBe(text);
  // The page says it, and nothing is sent again by itself.
  expect(Alert.alert).not.toHaveBeenCalled();
  await settle(60_000);
  expect(mac.calls("Send")).toHaveLength(1);
  type(renderer, "Run tests now");
  expect(shows(renderer, "chat-problem")).toBe(false);
});

test("shows text in the terminal that nobody sent, and sends in its place or takes it over", async () => {
  const mac = chatComputer();
  const renderer = await open(mac);
  const all = () => textOf(renderer.container);
  const draft = "half typed on computer";
  const refuse = async () => {
    mac.replies.Send = { refusal: { code: ChatRefusalCode.DRAFT, text: "Not sent.", draft } };
    type(renderer, "Mine");
    await press(renderer, "Send");
    mac.replies.Send = {};
  };
  await refuse();
  expect(all()).toContain("The terminal has text that was not sent");
  expect(all()).toContain(draft);
  expect(shows(renderer, "chat-problem")).toBe(false);
  expect(input(renderer).value).toBe("Mine");
  // Offline it cannot be sent in its place, so nothing offers to.
  const { store } = chatClientFor(mac.environment).terminal(reference);
  act(() => store.setState({ connection: "failed" }));
  expect(all()).not.toContain("Send mine instead");
  act(() => store.setState({ connection: "live" }));
  await press(renderer, "Send mine instead");
  expect(mac.calls("Send").at(-1)).toMatchObject({ text: "Mine", replaceDraft: true });
  expect(input(renderer).value).toBe("");

  await refuse();
  await press(renderer, "Edit that text");
  expect(input(renderer).value).toBe(draft);
  await press(renderer, "Send");
  expect(mac.calls("Send").at(-1)).toMatchObject({ text: draft, replaceDraft: true });
});

test("a message that fails after its page was left is told at once, and in its field on return", async () => {
  const mac = chatComputer();
  const reply = Promise.withResolvers<object>();
  mac.replies.Send = reply.promise;
  const left = await open(mac);
  type(left, "Run tests");
  await press(left, "Send");
  act(() => left.unmount());
  await act(async () => {
    reply.resolve({ refusal: { code: ChatRefusalCode.NOT_SENT, text: "Not sent. It is busy." } });
    await settle();
  });
  expect(Alert.alert).toHaveBeenCalledExactlyOnceWith(
    "Claude Code did not get your message",
    "Not sent. It is busy. Your words are still in the message field.",
  );
  const renderer = await open(mac);
  expect(input(renderer).value).toBe("Run tests");
  expect(textOf(byTestID(renderer, "chat-problem"))).toBe("Not sent. It is busy.");
  type(renderer, "Run all tests");
  expect(shows(renderer, "chat-problem")).toBe(false);
});

test("a dropped connection keeps the conversation and the draft, and sends nothing", async () => {
  const mac = chatComputer(new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone"));
  const renderer = await open(mac);
  type(renderer, "Run tests");
  expect(byTestID(renderer, "chat-field-send").props.disabled).toBe(true);
  accountInboxesStore.setState(
    [{ computer: { id: "env", name: "MacBook Pro", online: false } } as unknown as ComputerInbox],
    true,
  );
  await settle();
  expect(textOf(renderer.container)).toContain("MacBook Pro is offline");
  expect(input(renderer).value).toBe("Run tests");
});

test("a message leaves while the connection comes back; an answer waits for it", async () => {
  const mac = chatComputer();
  const renderer = await open(mac);
  const comingBack = () =>
    act(() =>
      chatClientFor(mac.environment).terminal(reference).store.setState({ connection: "waiting" }),
    );
  comingBack();
  type(renderer, "Run tests");
  await press(renderer, "Send");
  expect(mac.calls("Send")).toMatchObject([{ text: "Run tests" }]);
  expect(input(renderer).value).toBe("");
  // The question may have been answered elsewhere meanwhile.
  await mac.update(chatFull(asking(QUESTIONS.options)));
  comingBack();
  type(renderer, "Neither");
  expect(byTestID(renderer, "chat-field-send").props.disabled).toBe(true);
});

test("preserves Chat draft per terminal across unmount/remount, keeps Terminal view draft separate, and clears on send or access abort (SIGO-613)", async () => {
  const mac = chatComputer();
  terminalDrafts.set(target(), "terminal", "ls -la");
  const first = await open(mac);
  type(first, "check the migration");
  act(() => first.unmount());

  const second = await open(mac, { reference: other });
  expect(input(second).value).toBe("");
  type(second, "other terminal draft");
  act(() => second.unmount());

  const again = await open(mac);
  expect(input(again).value).toBe("check the migration");
  await press(again, "Send");
  expect(input(again).value).toBe("");
  expect(terminalDrafts.get(target(), "chat")).toBe("");
  expect(terminalDrafts.get(target(), "terminal")).toBe("ls -la");

  // Losing access clears the draft and blocks late writes.
  type(again, "sensitive draft");
  act(() => mac.lease.abort());
  expect(input(again).value).toBe("");
  type(again, "late write after abort");
  expect(input(again).value).toBe("");
});

const JPEG = { uri: "file:///a.jpg", base64: "/9j/" };

test("pictures go to the computer as they are picked, and leave with the message", async () => {
  const mac = chatComputer();
  mac.replies.PutImage = { path: "/tmp/sigo-chat.jpg" };
  const renderer = await open(mac);
  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [JPEG, JPEG],
  } as never);
  await attach(renderer, "library");
  const data = new Uint8Array([255, 216, 255]);
  const upload = { terminal: reference, data, mediaType: "image/jpeg" };
  expect(mac.calls("PutImage")).toEqual([upload, upload]);
  type(renderer, "Compare");
  await press(renderer, "Send");
  expect(mac.calls("Send")).toMatchObject([
    { text: "Compare", images: ["/tmp/sigo-chat.jpg", "/tmp/sigo-chat.jpg"] },
  ]);
});

test("a refused message restores text and pictures before new drafts and pictures", async () => {
  const mac = chatComputer();
  const renderer = await open(mac);
  async function addPicture(path: string) {
    mac.replies.PutImage = { path };
    vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
      canceled: false,
      assets: [JPEG],
    } as never);
    await attach(renderer, "library");
  }
  await addPicture("/tmp/first.jpg");
  let refuse: (reply: object) => void = () => undefined;
  mac.replies.Send = new Promise((resolve) => (refuse = resolve));
  type(renderer, "Compare");
  await press(renderer, "Send");
  type(renderer, "Next message");
  await addPicture("/tmp/second.jpg");
  await act(async () => refuse({ refusal: { code: ChatRefusalCode.NOT_SENT, text: "Busy" } }));
  expect(input(renderer).value).toBe("Compare\nNext message");
  mac.replies.Send = {};
  await press(renderer, "Send");
  expect(mac.calls("Send")).toMatchObject([
    { text: "Compare", images: ["/tmp/first.jpg"] },
    { text: "Compare\nNext message", images: ["/tmp/first.jpg", "/tmp/second.jpg"] },
  ]);
});

test("says why a picture did not come: nothing to paste, no camera, or the computer refused it", async () => {
  const mac = chatComputer();
  mac.replies.PutImage = { refusal: { text: "This device may only look." } };
  const renderer = await open(mac);
  const problem = () => textOf(byTestID(renderer, "chat-problem"));
  vi.mocked(Clipboard.getImageAsync).mockResolvedValueOnce(null);
  await attach(renderer, "paste");
  expect(problem()).toBe("There is no picture to paste.");
  vi.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValueOnce({
    granted: false,
  } as never);
  await attach(renderer, "camera");
  expect(problem()).toBe("Sigo may not use the camera. You can allow it in the system settings.");
  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [JPEG],
  } as never);
  await attach(renderer, "library");
  expect(problem()).toBe("This device may only look.");
  // A picture that is not on the computer does not go with a message.
  type(renderer, "Look");
  expect(byTestID(renderer, "chat-field-send").props.disabled).toBe(true);
});
