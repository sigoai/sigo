import type { ChatCommandList, ChatSnapshot } from "@sigo/conversations/client";
import {
  ChatCommandKind,
  ChatCommandSchema,
  ChatCommandSource,
  ChatDetailSchema,
  ChatRefusalCode,
  createProto,
} from "@sigo/daemon-protocol";
import { act, useState, type ComponentProps } from "react";
import { Linking } from "react-native";
import { KeyboardController, useKeyboardState } from "react-native-keyboard-controller";
import type { Root } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  asking,
  CHAT_RESULT_ROWS,
  CHAT_ROWS,
  CHAT_STEP_ROWS,
  chatRow,
  chatSnapshot,
  QUESTIONS,
  STATUSES,
} from "../../dev/gallery/chat-states.ts";
import { FIXED_NOW } from "../../dev/gallery/fixtures.ts";
import {
  byTestID,
  fakeChat,
  press,
  refusal,
  render,
  shows,
  textOf,
} from "../../test/chat-harness.ts";
import { ChatThread } from "./chat-thread/ChatThread.tsx";
import { NEW_CARD_MS } from "./request-card/useChatAnswer.ts";

vi.mock("./action-menu/ActionMenu.tsx", () => ({ ActionMenu: "ActionMenu" }));
vi.mock("react-native", async () => ({
  FlatList: (await import("../../test/flat-list.tsx")).FlatListMock,
  ActivityIndicator: "ActivityIndicator",
  Alert: { alert: vi.fn() },
  Image: "Image",
  Linking: { openURL: vi.fn(async () => true) },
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
  (await import("../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 20, left: 0 }),
}));

type Props = ComponentProps<typeof ChatThread>;

function Demo({ draft: initial, ...props }: Omit<Props, "onDraftChange">) {
  const [draft, setDraft] = useState(initial);
  return <ChatThread {...props} draft={draft} onDraftChange={setDraft} />;
}

function open(snapshot: ChatSnapshot = chatSnapshot(), props: Partial<Props> = {}) {
  const fake = fakeChat();
  const shown = (next: ChatSnapshot, changed: Partial<Props> = {}) => (
    <Demo
      chat={fake.chat}
      snapshot={next}
      computer="MacBook Pro"
      agentName="Claude Code"
      folder="sigo"
      now={FIXED_NOW}
      draft=""
      {...props}
      {...changed}
    />
  );
  const renderer = render(shown(snapshot));
  return {
    ...fake,
    renderer,
    update: (next: ChatSnapshot, changed?: Partial<Props>) =>
      act(() => renderer.render(shown(next, changed))),
  };
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const all = (renderer: Root) => textOf(renderer.container);
const input = (renderer: Root) => byTestID(renderer, "chat-field-input").props;
const type = (renderer: Root, text: string) => act(() => void input(renderer).onChangeText(text));
/** Types with the caret at the end, and waits for what that finds. */
async function writes(renderer: Root, text: string) {
  type(renderer, text);
  act(
    () =>
      void input(renderer).onSelectionChange({
        nativeEvent: { selection: { start: text.length, end: text.length } },
      }),
  );
  await wait(200);
}
const send = (renderer: Root) =>
  act(async () => byTestID(renderer, "chat-field-send").props.onPress());
const sendButton = (renderer: Root) => byTestID(renderer, "chat-field-send").props;

beforeEach(() => void vi.useFakeTimers({ now: FIXED_NOW }));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the conversation", () => {
  it("draws the rows as the computer grouped and worded them, under the name of their day", async () => {
    const { renderer, readDetail } = open(chatSnapshot({ rows: CHAT_STEP_ROWS }));
    const messages = () => textOf(byTestID(renderer, "chat-messages"));
    expect(messages()).toMatch(/^Today, \d+:14Wrap up SIGO-13/);
    expect(messages()).toContain("pnpm vitest run");
    expect(messages()).toContain("1 test failed");
    expect(messages()).toContain("Explore  Find every record kind in transcripts");
    expect(messages()).toContain("The conversation was compacted");

    readDetail.mockResolvedValue(
      createProto(ChatDetailSchema, { text: "Found 7 kinds.", foot: "4 steps" }),
    );
    await act(async () => byTestID(renderer, "chat-open-agent").props.onPress());
    expect(readDetail).toHaveBeenCalledWith("agent", expect.any(AbortSignal));
    expect(messages()).toContain("Found 7 kinds.4 steps");
  });

  it("offers to read a row again when it did not load", async () => {
    const { renderer, readDetail } = open(chatSnapshot({ rows: CHAT_STEP_ROWS }));
    readDetail.mockRejectedValueOnce(new Error("gone"));
    await act(async () => byTestID(renderer, "chat-open-agent").props.onPress());
    expect(all(renderer)).toContain("This did not load.");
    await press(renderer, "Try again");
    expect(readDetail).toHaveBeenCalledTimes(2);
  });

  it("leads from the files of an earlier turn to Changes", async () => {
    const onOpenChanges = vi.fn();
    const { renderer } = open(chatSnapshot({ rows: CHAT_RESULT_ROWS }), { onOpenChanges });
    expect(shows(renderer, "chat-result")).toBe(false);
    await press(renderer, "2 files changed, 38 lines added, 12 removed. Show changes");
    expect(onOpenChanges).toHaveBeenCalledWith(undefined);
  });

  it("shows a new result in place of the field, and goes on or takes words about it (rule T20)", async () => {
    const finished = chatSnapshot({ rows: CHAT_RESULT_ROWS });
    const props = { newResult: true, onHome: vi.fn() };
    const { renderer } = open(finished, props);
    expect(shows(renderer, "chat-field-input")).toBe(false);
    await press(renderer, "Looks good");
    await wait(NEW_CARD_MS);
    await press(renderer, "Back to Terminals");
    expect(props.onHome).toHaveBeenCalledOnce();

    const writer = open(finished, props).renderer;
    await press(writer, "Change something\u2026");
    expect(input(writer).autoFocus).toBe(true);
    expect(all(writer)).toContain("2 files changed");

    // Said on the page of the changes; and a draft is never taken away.
    const judged = open(finished, props);
    judged.update(finished, { verdict: "good" });
    expect(all(judged.renderer)).toContain("Back to Terminals");
    expect(shows(open(finished, { ...props, draft: "Docs" }).renderer, "chat-result")).toBe(false);
  });

  it("shows what runs now, the queued messages, and Stop while there is nothing to send", async () => {
    const { renderer, stop } = open(chatSnapshot({ status: STATUSES.working }));
    expect(textOf(byTestID(renderer, "chat-working"))).toBe("Running pnpm check2m");
    expect(all(renderer)).toContain("Then open a pull request.Waits for this turn to end");
    expect(textOf(byTestID(renderer, "chat-work"))).toBe(
      "Running the full check2 of 41 agent in the background",
    );
    await press(renderer, "Running the full check, 2 of 4 done");
    expect(textOf(byTestID(renderer, "chat-work"))).toMatch(/^Plan2 of 4.*Verify on a device/);

    stop.mockResolvedValueOnce(refusal("Claude Code is still working."));
    await act(async () => byTestID(renderer, "chat-field-stop").props.onPress());
    expect(textOf(byTestID(renderer, "chat-problem"))).toBe("Claude Code is still working.");
    type(renderer, "Also");
    expect(shows(renderer, "chat-field-stop")).toBe(false);
    expect(sendButton(renderer).disabled).toBe(false);
  });

  const scroll = (renderer: Root, y: number) =>
    act(
      () =>
        void byTestID(renderer, "chat-messages").props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height: 2000 },
            layoutMeasurement: { height: 600 },
          },
        }),
    );

  it("loads earlier messages near the top, and says when they did not load", async () => {
    const { renderer, loadOlder } = open(chatSnapshot({ older: true }));
    scroll(renderer, 900);
    expect(loadOlder).not.toHaveBeenCalled();
    let fail: (error: Error) => void = () => undefined;
    loadOlder.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    scroll(renderer, 10);
    scroll(renderer, 5);
    expect(loadOlder).toHaveBeenCalledOnce();
    expect(all(renderer)).toContain("Loading earlier messages");
    await act(async () => fail(new Error("gone")));
    expect(all(renderer)).toContain("Earlier messages did not load.");
    await press(renderer, "Try again");
    expect(loadOlder).toHaveBeenCalledTimes(2);
  });

  it("keeps the reader's place while they read further up, and counts what arrives below", async () => {
    const { renderer, update } = open();
    const list = () => byTestID(renderer, "chat-messages").props;
    // The list stays hidden until it has landed at the end, above the card.
    expect(list().style).toEqual({ opacity: 0 });
    act(() => {
      list().onContentSizeChange(390, 2000);
      list().onContentInsetChange({ top: 0, bottom: 120 });
    });
    await wait(20);
    expect(list().style).toEqual({ opacity: 1 });
    // Holding the first message still would push a new one under the card while the reader is at the end.
    expect(list().maintainVisibleContentPosition).toBeUndefined();
    expect(shows(renderer, "chat-jump")).toBe(false);

    scroll(renderer, 900);
    expect(list().maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
    expect(byTestID(renderer, "chat-jump").props.accessibilityLabel).toBe("Jump to latest");
    const reply = (id: string) =>
      chatRow({ id, at: FIXED_NOW, kind: { case: "reply", value: { text: id } } });
    update(chatSnapshot({ rows: [...CHAT_ROWS, reply("one"), reply("two")] }));
    expect(byTestID(renderer, "chat-jump").props.accessibilityLabel).toBe("2 new messages");
    act(() => void byTestID(renderer, "chat-jump").props.onPress());
    expect(shows(renderer, "chat-jump")).toBe(false);
  });

  it("puts the keyboard away on a tap on the messages, not on a drag or a long press", () => {
    const visible = vi.spyOn(KeyboardController, "isVisible").mockReturnValue(true);
    const { renderer } = open();
    const [area] = renderer.container.queryAll(
      ({ props }) => typeof props.onTouchStart === "function",
    );
    const touch = (timestamp: number, pageX = 30, touches: readonly object[] = [{}]) => ({
      nativeEvent: { pageX, pageY: 40, timestamp, touches },
    });
    act(() => {
      area?.props.onTouchStart(touch(0));
      area?.props.onTouchEnd(touch(50, 30, []));
    });
    expect(KeyboardController.dismiss).toHaveBeenCalledOnce();
    act(() => {
      area?.props.onTouchStart(touch(200));
      area?.props.onTouchMove(touch(230, 60));
      area?.props.onTouchEnd(touch(250, 30, []));
      area?.props.onTouchStart(touch(300));
      area?.props.onTouchEnd(touch(850, 30, []));
    });
    expect(KeyboardController.dismiss).toHaveBeenCalledOnce();
    visible.mockRestore();
  });
});

describe("a message", () => {
  it("leaves the field at once, and comes back with the reason when it did not go in", async () => {
    const { renderer, send: sent } = open();
    expect(input(renderer).placeholder).toBe("Message Claude Code");
    expect(sendButton(renderer).disabled).toBe(true);
    type(renderer, "  Run tests \n");
    let refuse: (reason: ReturnType<typeof refusal>) => void = () => undefined;
    sent.mockReturnValueOnce(new Promise((resolve) => (refuse = resolve)));
    await send(renderer);
    expect(sent).toHaveBeenCalledWith({ text: "Run tests", images: [], replaceDraft: false });
    expect(input(renderer).value).toBe("");
    await act(async () => refuse(refusal("Not sent. MacBook Pro did not reply.")));
    expect(input(renderer).value).toBe("Run tests");
    expect(textOf(byTestID(renderer, "chat-problem"))).toBe("Not sent. MacBook Pro did not reply.");
    // Nothing is sent again by itself.
    await wait(60_000);
    expect(sent).toHaveBeenCalledOnce();
    type(renderer, "Run tests now");
    expect(shows(renderer, "chat-problem")).toBe(false);
  });

  it("shows text in the terminal that nobody sent, and sends in its place or takes it over", async () => {
    const { renderer, send: sent } = open();
    const draft = refusal("", ChatRefusalCode.DRAFT, "half typed on computer");
    sent.mockResolvedValueOnce(draft);
    type(renderer, "Mine");
    await send(renderer);
    expect(all(renderer)).toContain("The terminal has text that was not sent");
    expect(all(renderer)).toContain("half typed on computer");
    expect(input(renderer).value).toBe("Mine");
    await press(renderer, "Send mine instead");
    expect(sent).toHaveBeenLastCalledWith({ text: "Mine", images: [], replaceDraft: true });
    expect(input(renderer).value).toBe("");

    sent.mockResolvedValueOnce(draft);
    type(renderer, "Mine");
    await send(renderer);
    await press(renderer, "Edit that text");
    expect(input(renderer).value).toBe("half typed on computer");
    await send(renderer);
    expect(sent).toHaveBeenLastCalledWith({
      text: "half typed on computer",
      images: [],
      replaceDraft: true,
    });
  });

  it("takes pictures with it, alone or with words, once they are on the computer", async () => {
    const pictures = { take: vi.fn(() => vi.fn()), remove: vi.fn(), add: vi.fn(), problem: "" };
    const saved = { id: "a", uri: "file:///a.jpg", savedAs: "/tmp/a.jpg" };
    const ready = open(chatSnapshot(), { pictures: { ...pictures, items: [saved] } });
    await send(ready.renderer);
    expect(ready.send).toHaveBeenCalledWith({
      text: "",
      images: ["/tmp/a.jpg"],
      replaceDraft: false,
    });
    expect(pictures.take).toHaveBeenCalledOnce();

    const pending = open(chatSnapshot(), {
      draft: "Look",
      pictures: { ...pictures, items: [saved, { id: "b", uri: "file:///b.jpg" }] },
    });
    expect(sendButton(pending.renderer)).toMatchObject({
      disabled: true,
      accessibilityLabel: "The picture is being sent",
    });
  });

  it("offers files after @, and a tap puts one in", async () => {
    const searchFiles = vi.fn(async () => [
      { name: "keymap.ts", dir: "src", mention: "src/keymap.ts" },
    ]);
    const { renderer } = open(chatSnapshot(), { searchFiles });
    await writes(renderer, "Fix @key");
    expect(searchFiles).toHaveBeenCalledWith("key", expect.any(AbortSignal));
    await press(renderer, "keymap.ts, src");
    expect(input(renderer).value).toBe("Fix @src/keymap.ts ");
  });
});

describe("the agent's commands and skills", () => {
  const { PROJECT, BUILTIN, PERSONAL, PLUGIN } = ChatCommandSource;
  const { COMMAND, SKILL } = ChatCommandKind;
  const listed = (
    ...commands: readonly (readonly [
      string,
      ChatCommandKind,
      ChatCommandSource,
      string?,
      string?,
    ])[]
  ): ChatCommandList => ({
    status: "listed",
    commands: commands.map(([name, kind, source, description = "", hint = ""]) =>
      createProto(ChatCommandSchema, { name, kind, source, description, hint }),
    ),
  });
  const CLAUDE = listed(
    ["/compact", COMMAND, BUILTIN, "Free up context", "[instructions]"],
    ["/model", COMMAND, BUILTIN, "Set the model"],
    ["/design-review", SKILL, PROJECT, "Compare a screen with its board"],
    ["/deploy", SKILL, PROJECT, "Ship it"],
    ["/research", SKILL, PERSONAL, "Read the design of others"],
    ["/acme:design", SKILL, PLUGIN, "Draw"],
  );
  const CODEX = listed(["/model", COMMAND, BUILTIN], ["$design", SKILL, PROJECT, "Draw"]);
  const rowsOf = (renderer: Root) => textOf(byTestID(renderer, "chat-commands"));

  function start(list: ChatCommandList = CLAUDE, ...rest: Parameters<typeof open>) {
    const opened = open(...rest);
    opened.readCommands.mockResolvedValue(list);
    return opened;
  }

  it("stand in groups after `/`, the project first, each with what it is and where it comes from", async () => {
    const { renderer } = start();
    await writes(renderer, "/");
    expect(rowsOf(renderer)).toBe(
      [
        "Project",
        "/deployProjectShip it",
        "/design-reviewProjectCompare a screen with its board",
        "Commands",
        "/compact [instructions]Built-inFree up context",
        "/modelBuilt-inSet the model",
        "Personal",
        "/researchPersonalRead the design of others",
        "Plugins",
        "/acme:designPluginDraw",
      ].join(""),
    );
  });

  it("are one ranked list while typing, by name and then by what they do, also after a full-width slash", async () => {
    const { renderer } = start();
    for (const typed of ["/design", "\uFF0Fdesign"]) {
      await writes(renderer, typed);
      expect(rowsOf(renderer)).toBe(
        [
          "/design-reviewProjectCompare a screen with its board",
          "/acme:designPluginDraw",
          "/researchPersonalRead the design of others",
        ].join(""),
      );
    }
  });

  it("end below the page's header, also over a keyboard and a card with pictures", async () => {
    const { renderer } = start();
    await writes(renderer, "/");
    const most = () =>
      byTestID(renderer, "chat-commands").queryAll(({ type: is }) => is === "FlatList")[0]?.props
        .style.maxHeight;
    const card = (height: number) =>
      act(
        () =>
          void byTestID(renderer, "chat-card").props.onLayout({
            nativeEvent: { layout: { height } },
          }),
      );
    card(50);
    expect(most()).toBe(320);
    // 844 high: 336 of keyboard, and the card with a row of pictures.
    vi.mocked(useKeyboardState).mockReturnValue(336);
    card(134);
    expect(most()).toBe(844 - 56 - 8 - 10 - 134 - 8 - 336);
    // A phone on its side: about two rows.
    vi.mocked(useKeyboardState).mockReturnValue(600);
    card(135);
    expect(most()).toBe(112);
    vi.mocked(useKeyboardState).mockReturnValue(false);
  });

  it("are there for a draft that is kept on the device, before the field tells where its caret is", async () => {
    const { renderer } = start();
    type(renderer, "/dep");
    await wait(0);
    expect(rowsOf(renderer)).toBe("/deployProjectShip it");
  });

  it("a skill and a command that needs words only go into the draft, and the caret stands after it", async () => {
    const { renderer, send: sent } = start(
      listed(
        ["/deploy", SKILL, PROJECT, "Ship it"],
        ["/rename", COMMAND, BUILTIN, "Name this conversation", "<name>"],
      ),
    );
    await writes(renderer, "\uFF0Fdep");
    await press(renderer, "/deploy, Project, Ship it");
    expect(input(renderer).value).toBe("/deploy ");
    expect(input(renderer).selection).toEqual({ start: 8, end: 8 });
    await writes(renderer, "/ren");
    await press(renderer, "/rename, Built-in, Name this conversation");
    expect(input(renderer).value).toBe("/rename ");
    expect(sent).not.toHaveBeenCalled();
    expect(shows(renderer, "chat-commands")).toBe(false);
  });

  it("one of the agent's own commands that needs no words runs, and pictures stay for the message", async () => {
    const pictures = {
      items: [{ id: "a", uri: "file:///a.jpg", savedAs: "/tmp/a.jpg" }],
      take: vi.fn(),
      remove: vi.fn(),
      add: vi.fn(),
      problem: "",
    };
    const { renderer, send: sent } = start(CLAUDE, chatSnapshot(), { pictures });
    await writes(renderer, "/comp");
    await press(renderer, "/compact, Built-in, Free up context");
    expect(sent).toHaveBeenCalledExactlyOnceWith({
      text: "/compact",
      images: [],
      replaceDraft: false,
    });
    expect(input(renderer).value).toBe("");
    expect(pictures.take).not.toHaveBeenCalled();
  });

  it("nothing runs while the computer is away; the command goes into the draft", async () => {
    const { renderer, send: sent } = start(CLAUDE, chatSnapshot({}, { connection: "waiting" }));
    await writes(renderer, "/mo");
    await press(renderer, "/model, Built-in, Set the model");
    expect(input(renderer).value).toBe("/model ");
    expect(sent).not.toHaveBeenCalled();
  });

  it("are there before the conversation has started", async () => {
    const { renderer } = start(CLAUDE, chatSnapshot({ rows: [], status: STATUSES.notStarted }));
    await writes(renderer, "/dep");
    expect(rowsOf(renderer)).toBe("/deployProjectShip it");
  });

  it("open after `$` for an agent that writes its skills so, and are plain text for others", async () => {
    const codex = start(CODEX);
    await writes(codex.renderer, "please run $de");
    await press(codex.renderer, "$design, Project, Draw");
    expect(input(codex.renderer).value).toBe("please run $design ");

    const claude = start();
    await writes(claude.renderer, "It costs $5");
    expect(shows(claude.renderer, "chat-commands")).toBe(false);
    await writes(claude.renderer, "It costs $50 or $6");
    expect(claude.readCommands).toHaveBeenCalledTimes(1);
  });

  it("from an older computer still show and go into the draft", async () => {
    const { renderer, send: sent } = start(listed(["/model", 0, 0, "Set the model"]));
    await writes(renderer, "/");
    await press(renderer, "/model, Set the model");
    expect(input(renderer).value).toBe("/model ");
    expect(sent).not.toHaveBeenCalled();
  });

  it("say that they load, that nothing fits, or that they did not load, and typing goes on", async () => {
    const { renderer, readCommands, send: sent } = start();
    let answer: (list: ChatCommandList) => void = () => undefined;
    readCommands.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await writes(renderer, "/");
    expect(rowsOf(renderer)).toContain("Loading commands and skills");
    await act(async () =>
      answer({ status: "failed", reason: "Claude Code did not answer in time." }),
    );
    expect(rowsOf(renderer)).toBe(
      "Commands and skills did not load. Claude Code did not answer in time.Try again",
    );
    await press(renderer, "Try again");
    expect(rowsOf(renderer)).toContain("/deploy");

    await writes(renderer, "/dpl");
    expect(rowsOf(renderer)).toBe("No command or skill matches /dpl.");
    await send(renderer);
    expect(sent).toHaveBeenCalledWith({ text: "/dpl", images: [], replaceDraft: false });
  });

  it("a list that is there stays when reading it again fails, and none is offered where there is none", async () => {
    const { renderer, readCommands } = start();
    await writes(renderer, "/dep");
    await writes(renderer, "");
    readCommands.mockResolvedValue({ status: "failed", reason: "No." });
    await writes(renderer, "/dep");
    expect(rowsOf(renderer)).toBe("/deployProjectShip it");

    const remote = start({ status: "unsupported" });
    await writes(remote.renderer, "/dep");
    expect(shows(remote.renderer, "chat-commands")).toBe(false);
  });

  it("a newer list takes the place of the one that is open, and the words and the rows in sight stay", async () => {
    const { renderer, readCommands } = start();
    await writes(renderer, "/");
    await writes(renderer, "");
    let answer: (list: ChatCommandList) => void = () => undefined;
    readCommands.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await writes(renderer, "/de");
    expect(rowsOf(renderer)).toContain("/deployProjectShip it");
    await act(async () =>
      answer(
        listed(
          ["/debug", SKILL, PROJECT, "Find it"],
          ["/deploy", SKILL, PROJECT, "Ship it at night"],
        ),
      ),
    );
    expect(rowsOf(renderer)).toBe("/debugProjectFind it/deployProjectShip it at night");
    expect(input(renderer).value).toBe("/de");
    const [list] = byTestID(renderer, "chat-commands").queryAll(({ type }) => type === "FlatList");
    expect(list?.props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
    expect(readCommands).toHaveBeenCalledTimes(2);
  });

  it("belong to the terminal, its agent and its folder; no other shows them", async () => {
    const opened = start();
    const other = fakeChat();
    const never = new Promise<ChatCommandList>(() => undefined);
    other.readCommands.mockReturnValue(never);
    const loading = async () => {
      expect(rowsOf(opened.renderer)).toBe("Loading commands and skills");
      opened.update(chatSnapshot());
      await wait(0);
      expect(rowsOf(opened.renderer)).toContain("/deploy");
    };
    await writes(opened.renderer, "/");
    opened.readCommands.mockReturnValueOnce(never);
    opened.update(chatSnapshot({ agentName: "Codex" }));
    await loading();
    opened.readCommands.mockReturnValueOnce(never);
    opened.update(chatSnapshot(), { folder: "berth" });
    await loading();
    opened.update(chatSnapshot(), { chat: other.chat });
    await loading();
  });
});

describe("a question", () => {
  const asks = (request: (typeof QUESTIONS)[keyof typeof QUESTIONS]) =>
    chatSnapshot({ status: asking(request) });

  it("is answered with one tap, but not by a tap meant for what was there before", async () => {
    const { renderer, answer } = open(asks(QUESTIONS.options));
    const option = () => byTestID(renderer, "request-option-2").props;
    expect(option().disabled).toBe(true);
    act(() => void option().onPress());
    expect(answer).not.toHaveBeenCalled();
    await wait(NEW_CARD_MS);
    expect(option().disabled).toBe(false);
    answer.mockResolvedValueOnce(refusal("Not sent. MacBook Pro did not reply."));
    await press(renderer, "Wait for Android");
    expect(answer).toHaveBeenCalledExactlyOnceWith("r1", [{ questionId: "q1", optionIds: ["2"] }]);
    expect(textOf(byTestID(renderer, "request-card-problem"))).toBe(
      "Not sent. MacBook Pro did not reply.",
    );
  });

  it("takes the person's own words from the message field, and gives them back when refused", async () => {
    const { renderer, answer, send: sent } = open(asks(QUESTIONS.options));
    await wait(NEW_CARD_MS);
    expect(input(renderer).placeholder).toBe("Or answer in your own words");
    answer.mockResolvedValueOnce(refusal("The question is gone."));
    type(renderer, "Ask me tomorrow");
    await send(renderer);
    expect(answer).toHaveBeenCalledWith("r1", [{ questionId: "q1", text: "Ask me tomorrow" }]);
    expect(input(renderer).value).toBe("Ask me tomorrow");
    expect(sent).not.toHaveBeenCalled();
  });

  it("counts the ticked answers on Send, and they leave together with the words", async () => {
    const { renderer, answer } = open(asks(QUESTIONS.several));
    await wait(NEW_CARD_MS);
    expect(sendButton(renderer).disabled).toBe(true);
    await press(renderer, "Types");
    await press(renderer, "Lint");
    await press(renderer, "Mobile tests");
    await press(renderer, "Lint");
    expect(byTestID(renderer, "request-option-3").props.accessibilityState.checked).toBe(true);
    expect(input(renderer).placeholder).toBe("Or your own words");
    expect(sendButton(renderer).accessibilityLabel).toBe("Send 2 answers");
    expect(textOf(byTestID(renderer, "chat-field-send"))).toBe("Send 2");
    expect(answer).not.toHaveBeenCalled();
    type(renderer, "and the Web");
    await send(renderer);
    expect(answer).toHaveBeenCalledWith("r3", [
      { questionId: "q1", optionIds: ["1", "3"], text: "and the Web" },
    ]);
  });

  it("asks several questions one by one, goes back, and answers them together", async () => {
    const { renderer, answer } = open(asks(QUESTIONS.many));
    await wait(NEW_CARD_MS);
    expect(all(renderer)).toContain("Question 1 of 2Where should it run?");
    await press(renderer, "CI");
    await wait(NEW_CARD_MS);
    await press(renderer, "Question 2 of 2. Back to question 1");
    await wait(NEW_CARD_MS);
    await press(renderer, "Here");
    await wait(NEW_CARD_MS);
    expect(answer).not.toHaveBeenCalled();
    await press(renderer, "Weekly");
    expect(answer).toHaveBeenCalledWith("r4", [
      { questionId: "q1", optionIds: ["1"] },
      { questionId: "q2", optionIds: ["2"] },
    ]);
  });

  it("shows a permission's command and files word for word", async () => {
    const { renderer } = open(asks(QUESTIONS.permission));
    const card = byTestID(renderer, "request-card");
    expect(textOf(card)).toContain("pnpm --filter @sigo/mobile test");
    expect(textOf(card)).toContain("src/keymap.ts+3 \u22121");
    expect(textOf(card)).toContain("No, and tell Claude what to do differently");
    // It takes no words of its own, so the field writes a message.
    expect(input(renderer).placeholder).toBe("Message Claude Code");
  });

  it("has no numbers on a phone; an attached keyboard's keys choose while the field is empty", async () => {
    const phone = open(asks(QUESTIONS.options));
    expect(textOf(byTestID(phone.renderer, "request-option-1"))).toBe("Mark as unverified");

    let digit: (key: number) => void = () => undefined;
    const stop = vi.fn();
    const numberKeys = vi.fn((onDigit: (key: number) => void) => {
      digit = onDigit;
      return stop;
    });
    const pad = open(asks(QUESTIONS.options), { numberKeys });
    await wait(NEW_CARD_MS);
    expect(textOf(byTestID(pad.renderer, "request-option-1"))).toBe("1Mark as unverified");
    type(pad.renderer, "2 more");
    await act(async () => digit(2));
    expect(pad.answer).not.toHaveBeenCalled();
    expect(textOf(byTestID(pad.renderer, "request-option-1"))).toBe("Mark as unverified");
    type(pad.renderer, "");
    await act(async () => digit(2));
    expect(pad.answer).toHaveBeenCalledWith("r1", [{ questionId: "q1", optionIds: ["2"] }]);
    pad.update(chatSnapshot());
    expect(stop).toHaveBeenCalledOnce();
  });

  it("stays while the person types, and its options come back with the keyboard down", async () => {
    vi.mocked(useKeyboardState).mockReturnValue(true);
    const { renderer } = open(asks(QUESTIONS.options));
    expect(shows(renderer, "request-card")).toBe(false);
    const folded = byTestID(renderer, "chat-folded-question");
    expect(textOf(folded)).toBe("Mark the Android items as unverified and move on to done?");
    act(() => void folded.props.onPress());
    expect(KeyboardController.dismiss).toHaveBeenCalledOnce();
    vi.mocked(useKeyboardState).mockReturnValue(false);
  });

  it("leaves with the answer, and shows what waits next", async () => {
    const onOpen = vi.fn();
    const { renderer, update } = open(asks(QUESTIONS.options), {
      next: { name: "relay", question: "Deploy now?", left: 2, onOpen },
      onHome: vi.fn(),
    });
    await wait(NEW_CARD_MS);
    await press(renderer, "Mark as unverified");
    update(chatSnapshot({ status: asking(QUESTIONS.options) }, { answeredHere: "r1" }));
    expect(shows(renderer, "request-card")).toBe(false);
    act(() => void byTestID(renderer, "chat-next").props.onPress());
    expect(onOpen).not.toHaveBeenCalled();
    await wait(NEW_CARD_MS);
    await press(renderer, "Next, 2 left. relay: Deploy now?");
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("says for a minute where somebody else answered it, and not when it was this device", async () => {
    const { renderer, update } = open(chatSnapshot({ status: STATUSES.answered }));
    await wait(1);
    expect(textOf(byTestID(renderer, "request-card-answered"))).toBe(
      "Mark the Android items as unverified and move on to done?Answered on MacBook ProMark as unverified",
    );
    update(chatSnapshot({ status: STATUSES.answered }, { answeredHere: "r1" }));
    expect(shows(renderer, "request-card-answered")).toBe(false);
    update(chatSnapshot({ status: STATUSES.answered }));
    await wait(60_000);
    expect(shows(renderer, "request-card-answered")).toBe(false);
  });

  it("cannot be answered from a device that may only look", async () => {
    const { renderer } = open(chatSnapshot({ status: asking(QUESTIONS.options), mayType: false }));
    await wait(NEW_CARD_MS);
    expect(byTestID(renderer, "request-option-1").props.disabled).toBe(true);
    expect(shows(renderer, "chat-field-input")).toBe(false);
  });
});

describe("the agent's own screen", () => {
  it("keeps its lines, and has the agent's words on the keys", async () => {
    const { renderer, press: pressed } = open(chatSnapshot({ status: STATUSES.panel }));
    expect(textOf(byTestID(renderer, "chat-panel-screen"))).toContain(
      " > 1. Default (recommended)  Opus 5.6\n   2. Sonnet ",
    );
    const key = (name: string) => byTestID(renderer, `chat-panel-key-${name}`);
    act(() => void key("enter").props.onPress());
    expect(pressed).not.toHaveBeenCalled();
    await wait(NEW_CARD_MS);
    expect(textOf(key("s"))).toBe("Use this session only");
    await act(async () => key("s").props.onPress());
    expect(key("down").props.accessibilityLabel).toBe("Down");
    pressed.mockResolvedValueOnce(refusal("This screen is gone."));
    await act(async () => key("down").props.onPress());
    expect(pressed.mock.calls).toEqual([
      ["p1", { key: "s" }],
      ["p1", { key: "down" }],
    ]);
    expect(all(renderer)).toContain("This screen is gone.");
  });

  it("takes what is typed, apart from the message's draft; a password shows as dots", async () => {
    const { renderer, press: pressed, update } = open(chatSnapshot(), { draft: "My message" });
    update(chatSnapshot({ status: STATUSES.password }));
    expect(input(renderer)).toMatchObject({
      value: "",
      placeholder: "Type into this screen",
      secureTextEntry: true,
    });
    type(renderer, "hunter2");
    expect(all(renderer)).not.toContain("hunter2");
    await send(renderer);
    expect(pressed).toHaveBeenCalledWith("p2", { text: "hunter2" });
    expect(input(renderer).value).toBe("");
    update(chatSnapshot());
    expect(input(renderer).value).toBe("My message");
  });

  it("opens a sign-in page on this device", async () => {
    const { renderer } = open(chatSnapshot({ status: STATUSES.signIn }));
    await press(renderer, "Open sign-in page");
    expect(Linking.openURL).toHaveBeenCalledWith("https://claude.ai/oauth");
  });

  it("takes the place of messages Sigo cannot read, and the field goes on working", async () => {
    const { renderer, press: pressed } = open(chatSnapshot({ rows: [], status: STATUSES.whole }));
    expect(textOf(byTestID(renderer, "chat-panel"))).toContain(
      "Shown as in the terminalSigo cannot read this version of Claude Code.",
    );
    type(renderer, "2");
    await send(renderer);
    expect(pressed).toHaveBeenCalledWith("p1", { text: "2" });
  });
});

describe("without a conversation", () => {
  const nothing = { state: undefined } as const;

  it("starts a new one with the person's words or an idea for them", async () => {
    const { renderer } = open(chatSnapshot({ rows: [], status: STATUSES.notStarted }));
    expect(textOf(byTestID(renderer, "chat-page"))).toContain(
      "What should we work on?Claude Code is ready in sigo.",
    );
    expect(input(renderer)).toMatchObject({
      accessibilityLabel: "Message Claude Code",
      placeholder: 'Try "fix lint errors"',
    });
    await press(renderer, "Fix the failing check");
    expect(input(renderer).value).toBe("Fix the failing check");
  });

  it("says that no agent runs, without a field to write in", () => {
    const { renderer } = open(chatSnapshot({ rows: [], status: STATUSES.noAgent }));
    expect(textOf(byTestID(renderer, "chat-page"))).toBe("No agent runs in this terminal.");
    expect(shows(renderer, "chat-field-input")).toBe(false);
  });

  it("loads quietly, also where only the status was watched, then says that it still waits", async () => {
    const onHome = vi.fn();
    const { renderer, update } = open(chatSnapshot({ rows: [], older: true }), { onHome });
    expect(shows(renderer, "chat-loading")).toBe(true);
    update(chatSnapshot({}, { ...nothing, connection: "waiting" }));
    // Writing goes on meanwhile, but nothing can leave.
    type(renderer, "Hello");
    expect(sendButton(renderer).disabled).toBe(true);
    expect(all(renderer)).not.toContain("Still waiting");
    await wait(8000);
    expect(all(renderer)).toContain("Still waiting for MacBook Pro");
    await press(renderer, "Back to Terminals");
    expect(onHome).toHaveBeenCalledOnce();
  });

  it("can be asked for again after an error", async () => {
    const { renderer, retry } = open(chatSnapshot({}, { ...nothing, connection: "failed" }));
    expect(all(renderer)).toContain("This conversation did not load");
    await press(renderer, "Try again");
    expect(retry).toHaveBeenCalledOnce();
  });

  it("says why it will not come", () => {
    const { renderer } = open(chatSnapshot({}, { ...nothing, connection: "ended" }));
    expect(all(renderer)).toBe("This device can no longer open MacBook Pro.");
    expect(shows(renderer, "chat-field-input")).toBe(false);
  });

  it("keeps the messages and the draft of a computer that went offline", () => {
    const { renderer } = open(chatSnapshot({}, { connection: "waiting" }), {
      offline: true,
      draft: "Later",
    });
    expect(textOf(byTestID(renderer, "chat-messages"))).toContain("Wrap up SIGO-13");
    expect(all(renderer)).toContain("MacBook Pro is offline");
    expect(input(renderer).value).toBe("Later");
    expect(sendButton(renderer).disabled).toBe(true);
  });
});
