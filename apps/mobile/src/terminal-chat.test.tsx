import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import type { InboxEntry } from "@sigo/terminals/contract";
import * as Clipboard from "expo-clipboard";
import * as ImagePicker from "expo-image-picker";
import { act, type ComponentProps } from "react";
import { ActionSheetIOS } from "react-native";
import type { Root } from "test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { chatClientFor } from "./chat-client.ts";
import { asking, CHAT_ROWS, IDLE, QUESTIONS } from "./dev/gallery/chat-states.ts";
import type { ComputerInbox } from "./inbox/account-inbox-feed.ts";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import { PageHeaderSlotProvider, type PageHeaderPatch } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { publishInto } from "./page-header/testing.ts";
import { hasChatSource, TerminalChat } from "./terminal-chat.tsx";
import { terminalDrafts } from "./terminal-drafts.ts";
import { chatComputer, chatFull, type ChatComputer } from "./test/chat-computer.ts";
import { byTestID, press, render, shows, textOf } from "./test/chat-harness.ts";
import { NEW_CARD_MS } from "./ui/patterns/request-card/useChatAnswer.ts";

vi.mock("react-native", () => ({
  ActionSheetIOS: { showActionSheetWithOptions: vi.fn() },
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
/** Chooses the way at `index` on the system's sheet: photos, camera, paste. */
const choose = (index: number) =>
  vi
    .mocked(ActionSheetIOS.showActionSheetWithOptions)
    .mockImplementationOnce((_, chosen) => chosen(index));

test("pictures go to the computer as they are picked, and leave with the message", async () => {
  const mac = chatComputer();
  mac.replies.PutImage = { path: "/tmp/sigo-chat.jpg" };
  const renderer = await open(mac);
  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [JPEG, JPEG],
  } as never);
  choose(0);
  await press(renderer, "Add a picture");
  const data = new Uint8Array([255, 216, 255]);
  const upload = { terminal: reference, data, mediaType: "image/jpeg" };
  expect(mac.calls("PutImage")).toEqual([upload, upload]);
  type(renderer, "Compare");
  await press(renderer, "Send");
  expect(mac.calls("Send")).toMatchObject([
    { text: "Compare", images: ["/tmp/sigo-chat.jpg", "/tmp/sigo-chat.jpg"] },
  ]);
});

test("says why a picture did not come: nothing to paste, no camera, or the computer refused it", async () => {
  const mac = chatComputer();
  mac.replies.PutImage = { refusal: { text: "This device may only look." } };
  const renderer = await open(mac);
  const problem = () => textOf(byTestID(renderer, "chat-problem"));
  vi.mocked(Clipboard.getImageAsync).mockResolvedValueOnce(null);
  choose(2);
  await press(renderer, "Add a picture");
  expect(problem()).toBe("There is no picture to paste.");
  vi.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValueOnce({
    granted: false,
  } as never);
  choose(1);
  await press(renderer, "Add a picture");
  expect(problem()).toBe("Sigo may not use the camera. You can allow it in the system settings.");
  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [JPEG],
  } as never);
  choose(0);
  await press(renderer, "Add a picture");
  expect(problem()).toBe("This device may only look.");
  // A picture that is not on the computer does not go with a message.
  type(renderer, "Look");
  expect(byTestID(renderer, "chat-field-send").props.disabled).toBe(true);
});
