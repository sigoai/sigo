// The conversations of a Bot on the phone, from page to page (SIGO-1485): the real pages, the real navigation and the
// real client, against a computer that keeps the conversations.
import { NEW_BOT_CONVERSATION } from "@sigo/bots/contract";
import { createBotComputer, sideConversation } from "@sigo/bots/testing";
import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, Fragment, useLayoutEffect, useState, type ReactNode } from "react";
import type { HeaderBarButtonItem } from "react-native-screens";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { openBotConversation } from "../mobile-navigation-bots.ts";
import {
  initialMobileNavigation,
  openBotFromHome,
  selectMobileTab,
  type MobileNavigationState,
} from "../mobile-navigation.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { barItem, headerSubviews, stackItemHeader, titleIn } from "../page-header/testing.ts";
import { useMobileNavigationActions } from "../sigo-navigation-actions.ts";
import { botDrafts } from "../terminal-drafts.ts";
import { approvalCard, questionCard, sampleBot } from "../test/bot-chat.tsx";
import { byTestID, press, render, shows, textOf } from "../test/chat-harness.ts";
import { SheetPresenceProvider } from "../ui/infra/sheet-presence/SheetPresenceProvider.tsx";

vi.mock("../ui/patterns/action-menu/ActionMenu.tsx", () => ({ ActionMenu: "ActionMenu" }));
vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", async () =>
  (await import("../test/bot-chat.tsx")).safeAreaMock(),
);
vi.mock("@expo/dom-webview", () => ({ DomWebView: "DomWebView" }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));
vi.mock("../ui/index.ts", async () => ({
  ...(await (await import("../test/bot-chat.tsx")).uiMock()),
  Sheet: (await import("../ui/infra/sheet/Sheet.tsx")).Sheet,
  SheetHeader: (await import("../ui/patterns/sheet-header/SheetHeader.tsx")).SheetHeader,
  ContextMenu: (await import("../ui/patterns/context-menu/ContextMenu.tsx")).ContextMenu,
  StatusDot: (await import("../ui/primitives/status-badge/StatusBadge.tsx")).StatusDot,
}));
vi.mock("./use-discovery-refresh.ts", () => ({
  useDiscoveryRefreshOnForeground: () => undefined,
}));
vi.mock("./bot-lend-cards.tsx", () => ({
  BotLendCards: () => null,
  useBotLend: () => ({ proposal: undefined }),
}));
vi.mock("./connectors/use-connector-cards.tsx", () => ({
  useConnectorCards: () => ({ render: () => null, sheet: null }),
}));
vi.mock("./bot-home.tsx", () => ({ BotHome: () => null }));
vi.mock("./bot-model-section.tsx", () => ({
  BotModelSection: "BotModelSection",
  useCodingPlanSignIn: () => ({ pending: false, start: vi.fn() }),
}));
const place = vi.hoisted(() => ({ target: undefined as unknown }));
vi.mock("./mobile-bot-target.ts", () => ({ mobileBotTarget: () => place.target }));
vi.mock("./use-bot-local-tasks.ts", async () => {
  const { noLocalTasks } = await import("../test/no-local-tasks.ts");
  return { useBotLocalTasks: () => ({ ...noLocalTasks(), target: place.target }) };
});

const { BotChatScreen } = await import("./bot-chat-screen.tsx");
const { BotConversationsScreen } = await import("./bot-conversations-screen.tsx");

const bot = sampleBot({
  environmentId: "env-mac",
  lastMessagePreview: "It went from 1.2 s to 90 ms.",
});
const ref = { environmentId: "env-mac", botId: bot.id };
const onBots = selectMobileTab(initialMobileNavigation(undefined), "bots");
const NOW = 9000;

type Computer = ReturnType<typeof createBotComputer>;
type Root = ReturnType<typeof render>;

interface Shown {
  readonly nav: MobileNavigationState;
  readonly back: () => void;
}

/** The pages of the stack, of which the last is on screen and the others stay mounted, as the shell does it. */
function Phone({
  start,
  onShown,
}: {
  readonly start: MobileNavigationState;
  readonly onShown: (shown: Shown) => void;
}) {
  const [nav, setNav] = useState(start);
  const { botPages, popDetail } = useMobileNavigationActions({
    setNav,
    dismissOverlays: () => undefined,
  });
  useLayoutEffect(() => {
    onShown({ nav, back: popDetail });
  });
  return nav.stack.map((entry, index) => {
    const page = {
      service: new URL("https://relay.example"),
      environmentName: "MacBook",
      online: true,
      active: index === nav.stack.length - 1,
      now: NOW,
      ...ref,
    };
    const { key } = entry;
    if (entry.kind === "bot-conversations")
      return (
        <PageStack key={key} screenId={key} header={{ title: "Conversations" }}>
          <BotConversationsScreen
            {...page}
            onOpenMain={popDetail}
            onOpen={(id) => botPages.open(ref, id)}
            onNew={() => botPages.open(ref, NEW_BOT_CONVERSATION)}
          />
        </PageStack>
      );
    if (entry.kind !== "bot" && entry.kind !== "bot-conversation") return <Fragment key={key} />;
    return (
      <PageStack key={key} screenId={key} header={{ title: "Bot" }}>
        <BotChatScreen
          {...page}
          conversation={entry.kind === "bot" ? undefined : entry.conversation}
          conversationGone={entry.kind === "bot" ? entry.conversationGone : undefined}
          task={entry.kind === "bot" ? entry.task : undefined}
          decision={entry.decision}
          link={entry.link}
          routes={{
            openList: botPages.openList,
            opened: (id) => botPages.opened(key, id),
            moveTo: (id) => botPages.moveTo(key, id),
            goTo: (place) => botPages.goTo(entry.ref, place),
            gone: () => botPages.gone(key),
            showTask: (id) => botPages.showTask(key, id),
            leave: () => botPages.leave(key),
          }}
          onOpenTerminal={vi.fn()}
        />
      </PageStack>
    );
  });
}

const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(50);
  });

async function phone(computer: Computer, start = openBotFromHome(onBots, { ref })) {
  place.target = computer.target;
  let seen: Shown = { nav: start, back: () => undefined };
  const root = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <SheetPresenceProvider>
        <Phone start={start} onShown={(shown) => (seen = shown)} />
      </SheetPresenceProvider>
    </QueryClientProvider>,
  );
  await settle();
  const topKey = () => seen.nav.stack.at(-1)?.key ?? "";
  /** The page that is on screen. */
  const top = () => {
    const [page] = root.container.queryAll(
      (node) => node.type === "ScreenStackItem" && node.props.screenId === topKey(),
    );
    if (!page) throw new Error("No page is on screen.");
    return { container: page } as unknown as Root;
  };
  return {
    root,
    top,
    kinds: () => seen.nav.stack.map(({ kind }) => kind),
    title() {
      // At the left, beside the system back button (decision 0234).
      const [left] = headerSubviews(
        stackItemHeader(root.container, topKey()),
        "ScreenStackHeaderLeftView",
      );
      return titleIn((left?.props as { children?: ReactNode } | undefined)?.children)?.title;
    },
    item: (label: string) => barItem(stackItemHeader(root.container, topKey()), label),
    async tap(testID: string) {
      act(() => byTestID(top(), testID).props.onPress());
      await settle();
    },
    async pressLabel(label: string) {
      await press(top(), label);
      await settle();
    },
    async pressBar(item: HeaderBarButtonItem | undefined) {
      if (item?.type !== "button") throw new Error("Not a button of the bar");
      act(() => item.onPress());
      await settle();
    },
    async back() {
      act(() => seen.back());
      await settle();
    },
    async write(text: string) {
      act(() => void byTestID(top(), "chat-field-input").props.onChangeText(text));
      await settle();
    },
    field: () => byTestID(top(), "chat-field-input").props,
    rows: () =>
      top()
        .container.queryAll(
          (node) =>
            typeof node.props.testID === "string" &&
            node.props.testID.startsWith("bot-conversation-row-") &&
            typeof node.props.accessibilityLabel === "string",
        )
        .map((node) => node.props.accessibilityLabel as string),
    /** The menu of the bar, whose last group is `Delete…`. */
    menu(label = "Rename, archive or delete") {
      const item = barItem(stackItemHeader(root.container, topKey()), label);
      if (item?.type !== "menu") return undefined;
      return item.menu.items.flatMap((entry) =>
        entry.type === "submenu" ? entry.items : [entry],
      ) as { readonly title: string; readonly onPress: () => void }[];
    },
    async choose(title: string) {
      const row = this.menu()?.find((entry) => entry.title === title);
      if (!row) throw new Error(`The menu has no ${title}`);
      act(() => row.onPress());
      await settle();
    },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  botDrafts.clearAll();
});

const refunds = sideConversation("side_refunds", {
  title: "Refunds after a partial capture",
  lastActivityAt: 3000,
});
const coupons = sideConversation("side_coupons", {
  title: "Coupon rounding",
  lastActivityAt: 4000,
  readSeq: 1,
  unread: true,
});
const safari = sideConversation("side_safari", { title: "Safari 15 support", archivedAt: 2000 });

it("lists Main first, the others by their last message, and marks the one that was not read until it is opened", async () => {
  const computer = createBotComputer(bot, [refunds, coupons, safari]);
  const app = await phone(computer);
  expect(app.kinds()).toEqual(["bot"]);
  const button = app.item("Conversations, 1 not read");
  expect(button).toMatchObject({ badge: { value: "" } });

  await app.pressBar(button);
  expect(app.title()).toBe("Conversations");
  expect(app.rows()).toEqual([
    "Main conversation. It went from 1.2 s to 90 ms.",
    "Coupon rounding. Done.. Not read",
    "Refunds after a partial capture. Done.",
  ]);
  await app.tap("bot-archived-conversations");
  expect(app.rows().at(-1)).toBe("Safari 15 support. Done.. Archived");

  await app.tap("bot-conversation-row-side_coupons");
  expect(app.title()).toBe("Coupon rounding");
  expect(computer.asked("MarkBotRead")).toEqual([
    { botId: "iris", conversationId: "side_coupons", readSeq: 2 },
  ]);
  await app.back();
  expect(app.kinds()).toEqual(["bot", "bot-conversations"]);
  expect(app.rows()).toContain("Coupon rounding. Done.");
  await app.back();
  expect(app.item("Conversations")).not.toHaveProperty("badge");
});

it("opens a conversation with its first message, and leaves none behind when nothing is sent", async () => {
  const computer = createBotComputer(bot);
  const app = await phone(computer);
  await app.pressBar(app.item("Conversations"));
  expect(textOf(app.top().container)).toContain(
    "A new conversation keeps a subject apart. Iris still knows its rules and what it remembers.",
  );
  await app.tap("bot-new-conversation");
  expect(app.title()).toBe("New conversation");
  expect(textOf(app.top().container)).toContain("What is this one about?");
  expect(app.menu()).toBeUndefined();
  await app.back();
  expect(computer.titles()).toEqual([""]);
  expect(computer.asked("SendBotMessage")).toEqual([]);

  await app.tap("bot-new-conversation");
  await app.write("Can we drop Safari 15?");
  await app.pressLabel("Send");
  const [sent] = computer.asked("SendBotMessage");
  expect(sent).toMatchObject({ opensConversation: true, text: "Can we drop Safari 15?" });
  expect(sent?.["conversationId"]).toMatch(/^side_[0-9a-f-]{36}$/);
  expect(app.title()).toBe("Can we drop Safari 15?");
  expect(app.kinds()).toEqual(["bot", "bot-conversations", "bot-conversation"]);

  act(() => void computer.says(String(sent?.["conversationId"]), "Yes, 5 of 100 use it."));
  await settle();
  expect(textOf(app.top().container)).toContain("Yes, 5 of 100 use it.");
  // The next message goes to the same conversation.
  await app.write("Then drop it.");
  await app.pressLabel("Send");
  expect(computer.asked("SendBotMessage")[1]).toEqual({
    botId: "iris",
    conversationId: sent?.["conversationId"],
    text: "Then drop it.",
    operationId: expect.any(String),
    opensConversation: false,
    attachmentIds: [],
    wantedAt: expect.any(Number),
  });
  await app.back();
  expect(app.rows()).toHaveLength(2);
});

/** The line under a message. */
const line = (app: { readonly top: () => Root }) =>
  shows(app.top(), "bot-message-line") ? textOf(byTestID(app.top(), "bot-message-line")) : "";
const times = (app: { readonly top: () => Root }, words: string) =>
  textOf(app.top().container).split(words).length - 1;
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

const WAITS = "Waits for MacBook. Kept on this iPhone and sent while Sigo is open.";

it("shows a first message at once, and finds it again when its answer was lost", async () => {
  const computer = createBotComputer(bot);
  const start = openBotConversation(openBotFromHome(onBots, { ref }), {
    ref,
    conversation: NEW_BOT_CONVERSATION,
  });
  const app = await phone(computer, start);
  computer.losing.add("SendBotMessage");
  computer.failing.set("GetBotConversation", new Error("Away"));
  await app.write("退款怎么算?");
  await app.pressLabel("Send");
  expect(app.field().value).toBe("");
  expect(times(app, "退款怎么算?")).toBe(1);
  expect(line(app)).toBe(WAITS);
  computer.losing.clear();
  computer.failing.clear();

  await app.write("And two cards?");
  // Nobody presses anything: the conversation tells that the message arrived, and it is not sent again.
  await pass(5_000);
  await settle();
  expect(computer.asked("SendBotMessage")).toHaveLength(1);
  expect(app.title()).toBe("退款怎么算?");
  expect(times(app, "退款怎么算?")).toBe(1);
  expect(app.field().value).toBe("And two cards?");
});

it("says what a message waits for from the third second on, and nothing once it arrived", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const app = await phone(computer);
  const release = computer.hold("SendBotMessage");
  await app.write("When is it paid back?");
  // No time passes: the field waits for no picture.
  await act(async () => void byTestID(app.top(), "chat-field-send").props.onPress());
  expect(times(app, "When is it paid back?")).toBe(1);
  expect(line(app)).toBe("");
  await pass(2900);
  expect(line(app)).toBe("");
  await pass(200);
  expect(line(app)).toBe(WAITS);
  release();
  await settle();
  expect(line(app)).toBe("");
  expect(times(app, "When is it paid back?")).toBe(1);
});

it("keeps a refused message with its reason, and gives its words back to change them", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const app = await phone(computer);
  computer.failing.set(
    "SendBotMessage",
    new DaemonRpcError(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.BOT_PAUSED, "paused"),
  );
  await app.write("When is it paid back?");
  await app.pressLabel("Send");
  expect(line(app)).toBe("Not sent. Iris is paused.");
  await app.tap("bot-message-edit");
  expect(line(app)).toBe("");
  expect(app.field().value).toBe("When is it paid back?");
});

it("changes, copies and cancels a message that waits from its menu, and sends the rest in order", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const app = await phone(computer);
  computer.failing.set("SendBotMessage", new Error("Away"));
  computer.failing.set("GetBotConversation", new Error("Away"));
  for (const words of ["One", "Two", "Three"]) {
    await app.write(words);
    await app.pressLabel("Send");
  }
  await pass(3_100);
  // Only the newest says what all of them wait for.
  expect(
    app
      .top()
      .container.queryAll((node) => node.type === "Text")
      .filter((node) => textOf(node).startsWith("Waits for")),
  ).toHaveLength(1);
  const menu = (words: string) => {
    const found = app
      .top()
      .container.queryAll((node) => node.type === "ActionMenu")
      .find(({ props }) => props.title === words);
    if (!found) throw new Error(`No menu for ${words}.`);
    return found.props;
  };
  const choose = (words: string, key: string) => act(async () => void menu(words).onAction(key));
  // The first may have arrived, so nothing can be changed about it.
  expect(() => menu("One")).toThrow("No menu for One.");
  expect(menu("Two").actions.map(({ label }: { readonly label: string }) => label)).toEqual([
    "Edit",
    "Copy",
    "Cancel message",
  ]);
  await choose("Two", "edit");
  expect(app.field().value).toBe("Two");
  await app.write("Two, but shorter");
  await app.pressLabel("Send");
  await choose("Three", "cancel");
  expect(line(app)).toBe("Canceled");
  computer.failing.clear();
  await pass(5_200);
  await settle();
  expect(
    computer
      .asked("SendBotMessage")
      .map(({ text }) => text)
      .slice(-2),
  ).toEqual(["One", "Two, but shorter"]);
  await app.tap("bot-message-undo");
  await settle();
  expect(computer.asked("SendBotMessage").at(-1)).toMatchObject({ text: "Three" });
});

it("keeps a draft in each conversation", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const app = await phone(computer);
  await app.write("To Main");
  await app.pressBar(app.item("Conversations"));
  await app.tap("bot-conversation-row-side_refunds");
  expect(app.field().value).toBe("");
  await app.write("About refunds");
  await app.back();
  await app.back();
  expect(app.field().value).toBe("To Main");
  await app.pressBar(app.item("Conversations"));
  await app.tap("bot-conversation-row-side_refunds");
  expect(app.field().value).toBe("About refunds");
  // Another device deletes it, and its words go with it.
  await app.back();
  act(() => computer.remove("side_refunds"));
  await settle();
  const draft = { serviceOrigin: "https://relay.example", ...ref, conversationId: "side_refunds" };
  expect(botDrafts.get(draft)).toBe("");
});

it("renames, and says why when the computer did not take the name", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const app = await phone(computer);
  // Main cannot be renamed, archived or deleted.
  expect(app.menu()).toBeUndefined();
  await app.pressBar(app.item("Conversations"));
  expect(byTestID(app.top(), "bot-conversation-row-iris").props).not.toHaveProperty("onLongPress");
  await app.tap("bot-conversation-row-side_refunds");
  expect(app.menu()?.map(({ title }) => title)).toEqual(["Rename…", "Archive", "Delete…"]);

  await app.choose("Rename…");
  expect(byTestID(app.top(), "bot-conversation-name").props.defaultValue).toBe(
    "Refunds after a partial capture",
  );
  act(() => byTestID(app.top(), "bot-conversation-name").props.onChangeText(" 退款 "));
  await app.tap("bot-conversation-save");
  expect(computer.asked("RenameBotConversation")).toEqual([
    { botId: "iris", conversationId: "side_refunds", title: "退款" },
  ]);
  expect(app.title()).toBe("退款");

  computer.failing.set("RenameBotConversation", new Error("Away"));
  await app.choose("Rename…");
  act(() => byTestID(app.top(), "bot-conversation-name").props.onChangeText("Coupons"));
  await app.tap("bot-conversation-save");
  expect(app.title()).toBe("退款");
  expect(textOf(app.top().container)).toContain("The computer did not reply. Try again.");
});

it("archives with one press, and the next message brings the conversation back", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const app = await phone(computer);
  await app.pressBar(app.item("Conversations"));
  act(() => byTestID(app.top(), "bot-conversation-row-side_refunds").props.onLongPress());
  await settle();
  await app.pressLabel("Archive");
  expect(app.rows()).toHaveLength(1);
  await app.tap("bot-archived-conversations");
  await app.tap("bot-conversation-row-side_refunds");
  expect(textOf(byTestID(app.top(), "bot-chat-archived"))).toBe(
    "Archived. Your next message brings it back.",
  );
  expect(app.menu()?.map(({ title }) => title)).toEqual(["Rename…", "Delete…"]);
  await app.write("One more thing");
  await app.pressLabel("Send");
  expect(shows(app.top(), "bot-chat-archived")).toBe(false);
  await app.back();
  expect(shows(app.top(), "bot-archived-conversations")).toBe(false);
  expect(app.rows()).toHaveLength(2);
});

it("says what a deletion loses, deletes once it is confirmed, and goes back to the list", async () => {
  const computer = createBotComputer(bot, [refunds, coupons]);
  const app = await phone(computer);
  await app.pressBar(app.item("Conversations, 1 not read"));
  await app.tap("bot-conversation-row-side_refunds");
  await app.choose("Delete…");
  const sheet = () => textOf(byTestID(app.top(), "bot-conversation-delete-sheet"));
  expect(sheet()).toContain("Delete “Refunds after a partial capture”?");
  expect(sheet()).toContain(
    "Its messages and the cards in it that you have not answered are deleted for good, but its Tasks stay.",
  );
  await app.pressLabel("Cancel");
  expect(computer.asked("DeleteBotConversation")).toEqual([]);

  computer.failing.set("DeleteBotConversation", new DaemonRpcError(StatusCode.INTERNAL, "", "No"));
  await app.choose("Delete…");
  await app.tap("bot-conversation-delete");
  expect(sheet()).toContain("The computer could not do it. Try again.");
  computer.failing.clear();
  await app.tap("bot-conversation-delete");
  expect(computer.asked("DeleteBotConversation").at(-1)).toEqual({
    botId: "iris",
    conversationId: "side_refunds",
  });
  expect(app.kinds()).toEqual(["bot", "bot-conversations"]);
  expect(app.rows()).toHaveLength(2);
});

it("shows Main with a word about it when the open conversation is deleted on another device", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const app = await phone(computer);
  await app.pressBar(app.item("Conversations"));
  await app.tap("bot-conversation-row-side_refunds");
  act(() => computer.remove("side_refunds"));
  await settle();
  expect(app.kinds()).toEqual(["bot"]);
  expect(textOf(app.top().container)).toContain("The conversation in this link no longer exists.");
});

it("puts what never reached a deleted conversation into the field of Main", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const app = await phone(computer);
  await app.pressBar(app.item("Conversations"));
  await app.tap("bot-conversation-row-side_refunds");
  computer.failing.set("SendBotMessage", new Error("Away"));
  const input = () => byTestID(app.top(), "chat-field-input");
  act(() => input().props.onChangeText("Refund the second order"));
  await app.tap("chat-field-send");
  act(() => computer.remove("side_refunds"));
  await settle();
  expect(app.kinds()).toEqual(["bot"]);
  expect(textOf(app.top().container)).toContain("Your words are in the field below.");
  expect(input().props.value).toBe("Refund the second order");
});

it("shows a card in its own conversation, and a link to it opens that conversation without reading Main", async () => {
  const unreadMain = { ...bot, lastMessageSeq: 5, readSeq: 4, unread: true };
  const computer = createBotComputer(
    unreadMain,
    [refunds],
    [
      questionCard("card-side", { conversationId: "side_refunds" }),
      approvalCard("card-main", { conversationId: bot.ownerConversationId }),
    ],
  );
  const linked = await phone(computer, openBotFromHome(onBots, { ref, decision: "card-side" }));
  expect(linked.kinds()).toEqual(["bot-conversation"]);
  expect(textOf(linked.top().container)).toContain("Also fix Chrome?");
  expect(computer.asked("MarkBotRead")).toEqual([]);

  const app = await phone(computer);
  const main = textOf(app.top().container);
  expect(main).toContain("Merge #12?");
  expect(main).not.toContain("Also fix Chrome?");
  await app.pressBar(app.item("Conversations"));
  expect(app.rows()).toEqual([
    expect.stringMatching(/^Main conversation\..*Needs you$/),
    "Refunds after a partial capture. Done.. Needs you",
  ]);
});

it("waits for the computer before it says that a pushed conversation does not exist", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const release = computer.hold();
  const start = openBotConversation(onBots, { ref, conversation: "side_refunds", name: "Iris" });
  const app = await phone(computer, start);
  expect(app.kinds()).toEqual(["bot-conversation"]);
  release();
  await settle();
  expect(app.title()).toBe("Refunds after a partial capture");
  const gone = await phone(
    computer,
    openBotConversation(onBots, { ref, conversation: "side_gone", name: "Iris" }),
  );
  expect(gone.kinds()).toEqual(["bot"]);
});

it("says under a message that other conversations hold up, until its turn runs", async () => {
  const computer = createBotComputer(bot, [refunds]);
  computer.update("side_refunds", {
    waitingTurn: { turnId: "turn-9", busyOwnerConversations: 3, busyOutsideConversations: 0 },
  });
  computer.wrote("side_refunds", "Write that down as a rule.", "turn-9");
  const app = await phone(
    computer,
    openBotConversation(onBots, { ref, conversation: "side_refunds" }),
  );
  expect(textOf(byTestID(app.top(), "bot-message-line"))).toBe(
    "Waits for its turn. Iris is busy in three other conversations.",
  );
  expect(shows(app.top(), "bot-message-edit") && shows(app.top(), "bot-message-cancel")).toBe(true);
  act(() => void computer.update("side_refunds", { waitingTurn: undefined }));
  await settle();
  expect(shows(app.top(), "bot-message-line")).toBe(false);
});

it("says that the older messages could not be summed up, tries again, and is quiet when it works", async () => {
  const computer = createBotComputer(bot, [refunds]);
  computer.wrote("side_refunds", "Write that down as a rule.", "turn-9");
  computer.update("side_refunds", { summaryFailed: true });
  const app = await phone(
    computer,
    openBotConversation(onBots, { ref, conversation: "side_refunds" }),
  );
  expect(textOf(byTestID(app.top(), "bot-summary-failed"))).toContain(
    "Iris could not sum up the older messages. Nothing is lost, but its answers are slower until it can.",
  );
  await app.pressLabel("Try again");
  expect(computer.asked("CompactBotContext")).toMatchObject([{ conversationId: "side_refunds" }]);
  act(() => void computer.update("side_refunds", { summaryFailed: undefined }));
  await settle();
  expect(shows(app.top(), "bot-summary-failed")).toBe(false);
});

it("says which message has no room, and starts the conversation fresh that it is in", async () => {
  const computer = createBotComputer(
    bot,
    [refunds],
    [
      {
        id: "card-full",
        botId: bot.id,
        conversationId: "side_refunds",
        kind: "error",
        status: "pending",
        version: 1,
        payload: {
          title: "This conversation is full",
          summary: "Iris could not sum up the older messages.",
          cause: "context_full",
          retryItemId: "side_refunds-1",
        },
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  );
  computer.wrote("side_refunds", "Write that down as a rule.", "turn-9");
  computer.update("side_refunds", { summaryFailed: true });
  const app = await phone(
    computer,
    openBotConversation(onBots, { ref, conversation: "side_refunds" }),
  );
  expect(textOf(byTestID(app.top(), "bot-message-line"))).toBe("Waits until there is room");
  expect(textOf(app.top().container)).toContain("This conversation is full");
  expect(shows(app.top(), "bot-summary-failed")).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  await app.pressLabel("Start fresh\u2026");
  await app.tap("bot-fresh-start-confirm");
  expect(computer.asked("StartCleanBotContext")).toMatchObject([
    { conversationId: "side_refunds" },
  ]);
});

it("shows nothing of Main and takes no message while a pushed conversation is not known yet", async () => {
  const computer = createBotComputer(bot, [refunds]);
  computer.wrote(bot.ownerConversationId, "Only for Main");
  // The Bot is read before the stream says which conversations it has.
  const connect = computer.hold("StreamBots");
  const app = await phone(
    computer,
    openBotConversation(onBots, { ref, conversation: "side_refunds", name: "Iris" }),
  );
  expect(computer.asked("GetBot")).not.toEqual([]);
  expect(textOf(app.top().container)).not.toContain("Only for Main");
  expect(shows(app.top(), "chat-field-input")).toBe(false);
  connect();
  await settle();
  expect(app.title()).toBe("Refunds after a partial capture");
  await app.write("Any news?");
  await app.pressLabel("Send");
  expect(computer.asked("SendBotMessage")).toMatchObject([{ conversationId: "side_refunds" }]);
});

it("leads to Main when the conversation was deleted while the phone was away", async () => {
  const computer = createBotComputer(bot, [refunds]);
  const app = await phone(
    computer,
    openBotConversation(onBots, { ref, conversation: "side_refunds" }),
  );
  act(() => void computer.says("side_refunds", "The second capture fails."));
  await settle();
  computer.remove("side_refunds", "unseen");
  act(() => computer.disconnect());
  await act(() => vi.advanceTimersByTimeAsync(5000));
  await settle();
  expect(app.kinds()).toEqual(["bot"]);
  expect(textOf(app.top().container)).toContain("The conversation in this link no longer exists.");
});

it("does not ask the card of a Routine conversation in Main", async () => {
  const computer = createBotComputer(
    bot,
    [refunds],
    [questionCard("card-routine", { conversationId: "routine_morning" })],
  );
  const app = await phone(computer);
  expect(textOf(app.top().container)).not.toContain("Also fix Chrome?");
  await app.pressBar(app.item("Conversations"));
  expect(app.rows()[0]).not.toContain("Needs you");
});
