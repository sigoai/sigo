import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SERVICE = new URL("https://sigo.example");

interface MockState {
  urlListeners: ((event: { url: string }) => void)[];
  backHandlers: { handler: () => boolean; active: boolean }[];
  splitLayout: { split: false } | { split: true; sidebarWidth: number };
  pushHandler: ((push: unknown) => void) | undefined;
  projectionChatAvailable: boolean;
  /** Terminal addresses a fresh directory lists for `core-1`; `undefined` while no directory is ready. */
  projectionAddresses: string[] | undefined;
  observerMounts: number;
  observerUnmounts: number;
  botMounts: number;
  botUnmounts: number;
  notificationPrewarm: (service: URL, environmentId: string) => void;
}

const mocks = vi.hoisted((): MockState => ({
  urlListeners: [],
  backHandlers: [],
  splitLayout: { split: false },
  pushHandler: undefined,
  projectionChatAvailable: false,
  projectionAddresses: undefined,
  observerMounts: 0,
  observerUnmounts: 0,
  botMounts: 0,
  botUnmounts: 0,
  notificationPrewarm: vi.fn(),
}));

vi.mock("react-native", () => ({
  BackHandler: {
    addEventListener: vi.fn((_event: string, handler: () => boolean) => {
      const entry = { handler, active: true };
      mocks.backHandlers.push(entry);
      return {
        remove: () => {
          entry.active = false;
          const idx = mocks.backHandlers.indexOf(entry);
          if (idx >= 0) mocks.backHandlers.splice(idx, 1);
        },
      };
    }),
  },
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Linking: {
    addEventListener: vi.fn((_event: string, listener: (event: { url: string }) => void) => {
      mocks.urlListeners.push(listener);
      return {
        remove: () => {
          const idx = mocks.urlListeners.indexOf(listener);
          if (idx >= 0) mocks.urlListeners.splice(idx, 1);
        },
      };
    }),
    getInitialURL: vi.fn(async () => null),
  },
  Platform: { OS: "ios" },
  StyleSheet: {
    absoluteFill: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
    create: <T,>(styles: T) => styles,
    hairlineWidth: 1,
  },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: mocks.splitLayout.split ? 1024 : 390, height: 844 }),
}));

vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: "GestureHandlerRootView",
}));

vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: "SafeAreaProvider",
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("expo-notifications", () => ({
  getLastNotificationResponse: vi.fn(() => null),
}));

vi.mock("./platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    surfaceCanvas: "#fff",
    surfaceSidebar: "#f5f5f5",
    surfaceTerminal: "#000",
    fgSubtle: "#777",
    line: "#ddd",
  }),
}));

vi.mock("./platform/theme/ThemeProvider.tsx", () => ({
  ThemeProvider: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("./platform/theme/fonts.ts", () => ({
  useAppFonts: () => true,
}));

vi.mock("./ui/infra/sheet-presence/SheetPresenceProvider.tsx", () => ({
  SheetPresenceProvider: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("./split/use-split-layout.ts", () => ({
  useSplitLayout: () => mocks.splitLayout,
}));

vi.mock("./account/use-service-choice.ts", () => ({
  useServiceChoice: () => ({
    service: SERVICE,
    choose: vi.fn(() => true),
  }),
}));

vi.mock("./app-signals.ts", () => ({
  AppSignalsContext: ({ children }: { children: ReactNode }) => children,
  createAppSignals: () => ({ attach: () => () => undefined }),
  useForeground: () => ({ active: true, resume: 0 }),
  useKeyboardVisible: () => false,
  useNetworkReconnect: () => ({ online: true, reconnectEpoch: 0 }),
  usePushResponses: (_active: boolean, onPush: (push: unknown) => void) => {
    mocks.pushHandler = onPush;
    return { pending: false, failed: false, dismiss: vi.fn() };
  },
}));

vi.mock("./inbox/inbox-screen.tsx", () => ({
  useNow: () => 1_000,
}));

vi.mock("./inbox/quick-reply.tsx", () => ({
  QuickReply: "QuickReply",
}));

vi.mock("./account/add-device.ts", () => ({
  addThisPhone: vi.fn(),
}));

vi.mock("./account/computer-screen.tsx", () => ({
  refusalMessages: {},
}));

vi.mock("./account/service-choice.ts", () => ({
  loadServiceChoice: () => SERVICE,
}));

vi.mock("./security/access-scopes.ts", () => ({
  bindMobileAccessQueries: vi.fn(),
  clearMobileEnvironment: vi.fn(),
  mobileAccess: { listen: () => () => undefined },
  restoreMobileAccessFences: vi.fn(),
}));

vi.mock("./ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  Card: "Card",
  EmptyState: "EmptyState",
  FormScrollView: "FormScrollView",
  GlassIconButton: "GlassIconButton",
  Icon: "Icon",
  IconButton: "IconButton",
  Menu: "Menu",
  supportsLiquidGlass: () => false,
}));

vi.mock("./account/pair-screen.tsx", () => ({
  PairScreen: "PairScreen",
}));

vi.mock("./account/service-switch.tsx", () => ({
  ServiceForm: "ServiceForm",
}));

vi.mock("./workspaces/workspace-join-sheet.tsx", () => ({
  WorkspaceJoinSheet: "WorkspaceJoinSheet",
}));

vi.mock("./environment/relay.ts", () => ({
  relayConnectionFor: () => ({ post: vi.fn(), stream: vi.fn(), access: undefined }),
  reconnectMobileEnvironment: vi.fn(),
  prewarmMobileNotification: mocks.notificationPrewarm,
}));

vi.mock("./environment/environment-projection.ts", () => ({
  useEnvironmentProjection: () => ({
    state: mocks.projectionAddresses
      ? {
          refusal: undefined,
          phase: "ready",
          projection: {
            directory: {
              environmentId: "env-1",
              name: "",
              cores: [
                {
                  coreId: "core-1",
                  name: "",
                  terminals: mocks.projectionAddresses.map((address) => ({
                    address,
                    name: null,
                    title: "",
                    state: "live",
                  })),
                },
              ],
            },
          },
        }
      : { refusal: undefined },
    terminal: mocks.projectionChatAvailable
      ? { state: "live", program: { key: "claude", agent: true }, chatHook: true, cwd: "/repo" }
      : { state: "live", program: { key: "shell", agent: false }, chatHook: false, cwd: "/repo" },
    reconnectNow: vi.fn(),
  }),
}));

vi.mock("./account/account-home.tsx", () => ({
  AccountHome: (props: Record<string, unknown>) => {
    const onSignedIn = props.onSignedIn as (signedIn: boolean) => void;
    useEffect(() => {
      onSignedIn(true);
    }, [onSignedIn]);
    return createElement("MockAccountHome", props);
  },
}));

vi.mock("./bots/bot-chat-screen.tsx", () => ({
  BotChatScreen: (props: Record<string, unknown>) => {
    useEffect(() => {
      mocks.botMounts += 1;
      return () => {
        mocks.botUnmounts += 1;
      };
    }, []);
    return createElement("MockBotChatScreen", props);
  },
}));

vi.mock("./terminal-observer.tsx", () => ({
  TerminalObserver: (props: Record<string, unknown>) => {
    useEffect(() => {
      mocks.observerMounts += 1;
      return () => {
        mocks.observerUnmounts += 1;
      };
    }, []);
    return createElement("MockTerminalObserver", props);
  },
}));

vi.mock("./terminal-chat.tsx", () => ({
  hasChatSource: () => mocks.projectionChatAvailable,
  TerminalChat: (props: Record<string, unknown>) => {
    useEffect(() => {
      mocks.observerMounts += 1;
      return () => {
        mocks.observerUnmounts += 1;
      };
    }, []);
    return createElement("MockTerminalChat", props);
  },
}));

import { headerSubviews, stackItemHeader } from "./page-header/testing.ts";
import { MobileScreen } from "./sigo.tsx";
import { botDrafts, terminalDrafts, terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalLink } from "./terminal-link.ts";

function renderShell(
  launch: Parameters<typeof MobileScreen>[0]["launch"] = {
    destination: undefined,
    fromLink: false,
  },
) {
  const queryClient = createTestQueryClient();
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  const render = () =>
    renderer.render(
      <QueryClientProvider client={queryClient}>
        <MobileScreen launch={launch} />
      </QueryClientProvider>,
    );
  act(() => render());
  return { renderer, rerender: () => act(() => render()) };
}

function findAllText(renderer: ReturnType<typeof createRoot>): string[] {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === "string") {
      out.push(node);
      return;
    }
    if (!node || typeof node !== "object") return;
    const children = (node as { children?: readonly unknown[] }).children;
    if (Array.isArray(children)) {
      for (const child of children) walk(child);
    }
  };
  walk(renderer.container);
  return out;
}

function accountHome(renderer: ReturnType<typeof createRoot>) {
  const node = renderer.container.queryAll((el) => el.type === "MockAccountHome")[0];
  if (!node) throw new Error("AccountHome not mounted");
  return node;
}

function terminalObserver(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "MockTerminalObserver")[0];
}

function terminalChat(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "MockTerminalChat")[0];
}

function botChat(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "MockBotChatScreen")[0];
}

function screenStacks(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "ScreenStack");
}

function screenStackItems(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "ScreenStackItem");
}

/** System back button / swipe-back on the top pushed page: native pop reported through `onDismissed`. */
function nativeBack(renderer: ReturnType<typeof createRoot>) {
  const top = screenStackItems(renderer).at(-1);
  act(() => (top?.props.onDismissed as () => void)());
}

function dispatchBack(): boolean {
  let handled = false;
  act(() => {
    for (const entry of mocks.backHandlers.toReversed()) {
      if (entry.active && entry.handler()) {
        handled = true;
        return;
      }
    }
  });
  return handled;
}

beforeEach(() => {
  mocks.urlListeners.length = 0;
  mocks.backHandlers.length = 0;
  mocks.splitLayout = { split: false };
  mocks.pushHandler = undefined;
  mocks.projectionChatAvailable = false;
  mocks.observerMounts = 0;
  mocks.observerUnmounts = 0;
  mocks.botMounts = 0;
  mocks.botUnmounts = 0;
  terminalDrafts.clearAll();
  botDrafts.clearAll();
});

afterEach(() => {
  terminalDrafts.clearAll();
  botDrafts.clearAll();
});

describe("MobileScreen navigation stack (SIGO-615)", () => {
  it("never renders Back to terminal header on Home and unmounts TerminalScreen on pop while keeping drafts", () => {
    const { renderer } = renderShell();
    expect(accountHome(renderer).props.tab).toBe("inbox");
    expect(terminalObserver(renderer)).toBeUndefined();

    // Open terminal from Spaces tab and save a draft in memory.
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("spaces"));
    const ref = { environmentId: "env-1", coreId: "core-1", address: "t1" };
    const link = terminalLink(SERVICE, "env-1", ref);
    const target = terminalDraftTargetFromLink(link);
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        ref,
        false,
        "zsh",
      ),
    );

    expect(mocks.observerMounts).toBe(1);
    expect(mocks.observerUnmounts).toBe(0);
    // Terminal uses the system back button, titled by the root item ("Spaces").
    expect(screenStackItems(renderer)[0]?.props.headerConfig).toMatchObject({ title: "Spaces" });
    terminalDrafts.set(target, "terminal", "git status");

    // Pop back: TerminalScreen unmounts completely, Home returns to Spaces without any Back to terminal bar.
    nativeBack(renderer);
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(mocks.observerUnmounts).toBe(1);
    expect(accountHome(renderer).props.tab).toBe("spaces");
    expect(findAllText(renderer).join(" ")).not.toContain("Back to terminal");
    expect(terminalDrafts.get(target, "terminal")).toBe("git status");

    // Android hardware back on root tab returns false to let OS exit.
    expect(dispatchBack()).toBe(false);

    // Reopening the terminal mounts a fresh view while the draft remains intact.
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        ref,
        false,
        "zsh",
      ),
    );
    expect(mocks.observerMounts).toBe(2);
    expect(terminalDrafts.get(target, "terminal")).toBe("git status");
    act(() => renderer.unmount());
  });

  it("clears the draft of a pane the fresh directory no longer lists and keeps the open pane's draft (SIGO-716)", () => {
    const { renderer } = renderShell();
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("spaces"));
    const open = { environmentId: "env-1", coreId: "core-1", address: "t1" };
    const closed = { environmentId: "env-1", coreId: "core-1", address: "t2" };
    const openTarget = terminalDraftTargetFromLink(terminalLink(SERVICE, "env-1", open));
    const closedTarget = terminalDraftTargetFromLink(terminalLink(SERVICE, "env-1", closed));
    terminalDrafts.set(openTarget, "terminal", "keep me");
    terminalDrafts.set(closedTarget, "terminal", "pane is gone");
    mocks.projectionAddresses = ["t1"];
    try {
      act(() =>
        (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
          open,
          false,
          "zsh",
        ),
      );
      expect(terminalDrafts.get(openTarget, "terminal")).toBe("keep me");
      expect(terminalDrafts.get(closedTarget, "terminal")).toBe("");
    } finally {
      mocks.projectionAddresses = undefined;
      act(() => renderer.unmount());
    }
  });

  it("pops Bots -> Bot conversation -> Terminal back to the Bot conversation and then to Bots", () => {
    const { renderer } = renderShell();
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)(
        { environmentId: "env-1", botId: "bot-1" },
        "MacBook",
        true,
      ),
    );
    expect(botChat(renderer)?.props.active).toBe(true);
    expect(mocks.botMounts).toBe(1);

    // Push terminal from inside BotChatScreen: BotChatScreen stays mounted underneath while Terminal is on top.
    const ref = { environmentId: "env-1", coreId: "core-1", address: "t-bot" };
    act(() =>
      (botChat(renderer)?.props.onOpenTerminal as (...args: unknown[]) => void)(ref, "Agent"),
    );
    expect(botChat(renderer)?.props.active).toBe(false);
    expect(mocks.observerMounts).toBe(1);

    // Hardware back pops Terminal -> unmounts Terminal and reactivates BotChatScreen without remounting it.
    expect(dispatchBack()).toBe(true);
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(mocks.observerUnmounts).toBe(1);
    expect(botChat(renderer)?.props.active).toBe(true);
    expect(mocks.botMounts).toBe(1);
    expect(mocks.botUnmounts).toBe(0);

    // Second hardware back pops BotChatScreen -> unmounts Bot and returns to Bots tab.
    expect(dispatchBack()).toBe(true);
    expect(botChat(renderer)).toBeUndefined();
    expect(mocks.botUnmounts).toBe(1);
    expect(accountHome(renderer).props.tab).toBe("bots");
    expect(findAllText(renderer).join(" ")).not.toContain("Back to terminal");
    act(() => renderer.unmount());
  });

  it("supports explicit Inbox jump from Chat RequestCard and Spaces jump from connection banner", () => {
    mocks.projectionChatAvailable = true;
    const { renderer } = renderShell();
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)(
        { environmentId: "env-1", botId: "bot-1" },
        "MacBook",
        true,
      ),
    );
    act(() =>
      (botChat(renderer)?.props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", address: "t-chat" },
        "Claude",
      ),
    );
    expect(terminalChat(renderer)).toBeDefined();

    // RequestCard "N more" calls onInbox -> clears entire stack and switches to Inbox.
    act(() => (terminalChat(renderer)?.props.onInbox as () => void)());
    expect(terminalChat(renderer)).toBeUndefined();
    expect(botChat(renderer)).toBeUndefined();
    expect(accountHome(renderer).props.tab).toBe("inbox");

    // In terminal view, TerminalConnectionBanner "Back to Spaces" calls onSpaces -> clears stack and switches to Spaces.
    mocks.projectionChatAvailable = false;
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", address: "t-err" },
        true,
        "zsh",
      ),
    );
    expect(terminalObserver(renderer)).toBeDefined();
    act(() => (terminalObserver(renderer)?.props.onSpaces as () => void)());
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(accountHome(renderer).props.tab).toBe("spaces");
    act(() => renderer.unmount());
  });

  it("resets the detail stack on foreground terminal deep link or bot push without piling stale terminals", () => {
    const { renderer } = renderShell();
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("spaces"));
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", address: "t-old" },
        false,
        "Old",
      ),
    );
    expect((terminalObserver(renderer)?.props.pageHeader as { title: string }).title).toBe("Old");

    // Foreground deep link replaces stack and sets root tab to Inbox.
    const incoming = terminalLink(SERVICE, "env-2", {
      environmentId: "env-2",
      coreId: "core-2",
      address: "t-new",
    });
    act(() => {
      for (const listener of mocks.urlListeners) listener({ url: incoming.href });
    });
    expect((terminalObserver(renderer)?.props.pageHeader as { title: string }).title).toBe("t-new");
    expect(screenStackItems(renderer)[0]?.props.headerConfig).toMatchObject({ title: "Inbox" });

    // The verified notification requests a channel before changing the navigation.
    vi.mocked(mocks.notificationPrewarm).mockImplementationOnce((service, environmentId) => {
      expect(service.origin).toBe(SERVICE.origin);
      expect(environmentId).toBe("env-3");
      expect(terminalObserver(renderer)).toBeDefined();
      expect(botChat(renderer)).toBeUndefined();
    });
    act(() =>
      mocks.pushHandler?.({
        service: SERVICE,
        bot: { environmentId: "env-3", botId: "bot-9", botName: "Helper" },
      }),
    );
    expect(mocks.notificationPrewarm).toHaveBeenCalledWith(SERVICE, "env-3");
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(botChat(renderer)?.props.botId).toBe("bot-9");
    expect(dispatchBack()).toBe(true);
    expect(botChat(renderer)).toBeUndefined();
    expect(accountHome(renderer).props.tab).toBe("bots");
    act(() => renderer.unmount());
  });

  it("preserves active terminal, draft, and bot selection across narrow <-> iPad split breakpoint changes", () => {
    const { renderer, rerender } = renderShell();
    const ref = { environmentId: "env-1", coreId: "core-1", address: "t-split" };
    const link = terminalLink(SERVICE, "env-1", ref);
    const target = terminalDraftTargetFromLink(link);
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        ref,
        true,
        "Split Term",
      ),
    );
    terminalDrafts.set(target, "terminal", "keep across resize");
    expect(screenStacks(renderer)).toHaveLength(1);
    expect(terminalObserver(renderer)?.props.tablet).toBe(false);

    // Resize to iPad split: root modal host ScreenStack wraps side-by-side SplitShell with one single-item
    // stack per column (sidebar and detail, SIGO-663), keeping terminal + draft + selection.
    mocks.splitLayout = { split: true, sidebarWidth: 340 };
    rerender();
    expect(screenStacks(renderer)).toHaveLength(3);
    expect(terminalObserver(renderer)?.props.tablet).toBe(true);
    expect(accountHome(renderer).props.selected).toEqual(ref);
    expect(terminalDrafts.get(target, "terminal")).toBe("keep across resize");
    expect(findAllText(renderer).join(" ")).not.toContain("Back to terminal");

    // Resize back to narrow: restores native ScreenStack with the same active terminal and draft intact.
    mocks.splitLayout = { split: false };
    rerender();
    expect(screenStacks(renderer)).toHaveLength(1);
    expect(screenStackItems(renderer)).toHaveLength(2);
    expect(terminalObserver(renderer)?.props.tablet).toBe(false);
    expect((terminalObserver(renderer)?.props.pageHeader as { title: string }).title).toBe(
      "Split Term",
    );
    expect(terminalDrafts.get(target, "terminal")).toBe("keep across resize");
    expect(findAllText(renderer).join(" ")).not.toContain("Back to terminal");
    act(() => renderer.unmount());
  });
});

describe("MobileScreen native push/pop transitions & swipe-back (SIGO-616)", () => {
  it("titles the Bot chat system back button with the source root page (Inbox or Bots)", () => {
    const { renderer } = renderShell();
    const openBot = () =>
      act(() =>
        (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)(
          { environmentId: "env-1", botId: "bot-1" },
          "MacBook",
          true,
        ),
      );
    // Opened from an Inbox Bot row: the hidden root header carries `Inbox` as the system back title.
    openBot();
    let [rootItem, botItem] = screenStackItems(renderer);
    expect(rootItem?.props.headerConfig).toEqual({ hidden: true, title: "Inbox" });
    expect(botItem?.props.headerConfig).toMatchObject({ hidden: false, largeTitle: false });
    act(() => botItem?.props.onDismissed());

    // Opened from the Bots list: back title `Bots`.
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    openBot();
    [rootItem, botItem] = screenStackItems(renderer);
    expect(rootItem?.props.headerConfig).toEqual({ hidden: true, title: "Bots" });
    expect(botItem?.props.headerConfig).toMatchObject({ hidden: false, largeTitle: false });
  });

  it("renders narrow stack items inside native ScreenStack with native headers and left-edge-only swipe-back", () => {
    const { renderer } = renderShell();
    expect(screenStacks(renderer)).toHaveLength(1);
    expect(screenStackItems(renderer)).toHaveLength(1);

    const rootItem = screenStackItems(renderer)[0]!;
    expect(rootItem.props.screenId).toBe("root");
    expect(rootItem.props.activityState).toBe(2);
    // Root header stays hidden (each tab hosts its own native bar) but carries the active tab title so
    // the first pushed detail gets the system back title "Inbox" / "Bots" / "Spaces".
    expect(rootItem.props.headerConfig).toEqual({ hidden: true, title: "Inbox" });
    expect(rootItem.props.gestureEnabled).toBe(false);
    expect(rootItem.props.fullScreenSwipeEnabled).toBe(false);

    // Push Bot, then Terminal on top of Bot: 3 native ScreenStackItems mounted simultaneously.
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    expect(screenStackItems(renderer)[0]?.props.headerConfig).toEqual({
      hidden: true,
      title: "Bots",
    });
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)(
        { environmentId: "env-1", botId: "bot-1" },
        "MacBook",
        true,
      ),
    );
    expect(screenStackItems(renderer)).toHaveLength(2);

    const ref = { environmentId: "env-1", coreId: "core-1", address: "t-wide" };
    act(() =>
      (botChat(renderer)?.props.onOpenTerminal as (...args: unknown[]) => void)(ref, "Wide Term"),
    );
    const items = screenStackItems(renderer);
    expect(items).toHaveLength(3);

    const botItem = items[1]!;
    const terminalItem = items[2]!;
    // Bot chat: pinned standard native bar declared by the shell from the first frame, with the system back button
    // titled by the hidden root header (`Bots`); the page later adds the Bot name capsule (bot-screens.test).
    expect(botItem.props.headerConfig).toMatchObject({
      hidden: false,
      title: "Bot",
      largeTitle: false,
    });
    expect(botItem.props.headerConfig.hideBackButton).toBeUndefined();
    // Terminal declares a visible standard native bar from its first frame (SIGO-661).
    expect(terminalItem.props.headerConfig).toMatchObject({ hidden: false, title: "Wide Term" });
    for (const detailItem of [botItem, terminalItem]) {
      expect(detailItem.props.activityState).toBe(2);
      expect(detailItem.props.stackPresentation).toBe("push");
      expect(detailItem.props.stackAnimation).toBe("default");
      expect(detailItem.props.gestureEnabled).toBe(true);
      // Explicitly false so iOS 26+ does not steal horizontal wide-terminal panning.
      expect(detailItem.props.fullScreenSwipeEnabled).toBe(false);
      expect(detailItem.props.hideKeyboardOnSwipe).toBe(true);
    }

    // Underlying Bot screen must stay visibly laid out inside its ScreenStackItem (no display: "none")
    // so interactive swipe-back reveals it underneath the sliding Terminal.
    const hiddenViews = botItem.queryAll(
      (el) =>
        el.type === "View" &&
        (el.props.style as { display?: string } | undefined)?.display === "none",
    );
    expect(hiddenViews).toHaveLength(0);

    act(() => renderer.unmount());
  });

  it("commits Pop on native onDismissed, preserves draft on unmount, and ignores duplicate dismiss events", () => {
    const { renderer } = renderShell();
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)(
        { environmentId: "env-1", botId: "bot-1" },
        "MacBook",
        true,
      ),
    );
    const ref = { environmentId: "env-1", coreId: "core-1", address: "t-swipe" };
    const link = terminalLink(SERVICE, "env-1", ref);
    const target = terminalDraftTargetFromLink(link);
    act(() =>
      (botChat(renderer)?.props.onOpenTerminal as (...args: unknown[]) => void)(ref, "Swipe Term"),
    );
    terminalDrafts.set(target, "terminal", "unsent swipe draft");

    const terminalItem = screenStackItems(renderer)[2]!;
    const dismissTerminal = terminalItem.props.onDismissed as () => void;
    expect(typeof dismissTerminal).toBe("function");

    // Native left-edge swipe completes -> onDismissed unmounts Terminal and reveals Bot without remounting Bot.
    act(() => dismissTerminal());
    expect(screenStackItems(renderer)).toHaveLength(2);
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(mocks.observerUnmounts).toBe(1);
    expect(botChat(renderer)?.props.active).toBe(true);
    expect(mocks.botMounts).toBe(1);
    expect(mocks.botUnmounts).toBe(0);
    expect(terminalDrafts.get(target, "terminal")).toBe("unsent swipe draft");

    // Duplicate onDismissed for the already-popped terminal key must NOT double-pop the Bot screen underneath.
    act(() => dismissTerminal());
    expect(screenStackItems(renderer)).toHaveLength(2);
    expect(botChat(renderer)).toBeDefined();

    // Now hardware back pops Bot in JS, and a subsequent late native onDismissed for Bot is also a safe no-op.
    const botItem = screenStackItems(renderer)[1]!;
    const dismissBot = botItem.props.onDismissed as () => void;
    expect(dispatchBack()).toBe(true);
    expect(screenStackItems(renderer)).toHaveLength(1);
    expect(botChat(renderer)).toBeUndefined();
    expect(mocks.botUnmounts).toBe(1);
    act(() => dismissBot());
    expect(screenStackItems(renderer)).toHaveLength(1);
    expect(accountHome(renderer).props.tab).toBe("bots");
    act(() => renderer.unmount());
  });

  it("preserves active Bot conversation across narrow <-> iPad split breakpoint transitions", () => {
    const { renderer, rerender } = renderShell();
    const botRef = { environmentId: "env-1", botId: "bot-42" };
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)(
        botRef,
        "MacBook",
        true,
      ),
    );
    expect(screenStacks(renderer)).toHaveLength(1);
    expect(botChat(renderer)?.props.tablet).toBe(false);
    const botDraftTarget = {
      serviceOrigin: SERVICE.origin,
      environmentId: botRef.environmentId,
      botId: botRef.botId,
    };
    botDrafts.set(botDraftTarget, "keep bot draft across resize");

    mocks.splitLayout = { split: true, sidebarWidth: 340 };
    rerender();
    expect(screenStacks(renderer)).toHaveLength(3);
    expect(botChat(renderer)?.props.tablet).toBe(true);
    expect(botChat(renderer)?.props.botId).toBe("bot-42");
    expect(accountHome(renderer).props.selectedBot).toEqual(botRef);
    expect(botDrafts.get(botDraftTarget)).toBe("keep bot draft across resize");

    mocks.splitLayout = { split: false };
    rerender();
    expect(screenStacks(renderer)).toHaveLength(1);
    expect(screenStackItems(renderer)).toHaveLength(2);
    expect(botChat(renderer)?.props.tablet).toBe(false);
    expect(botChat(renderer)?.props.botId).toBe("bot-42");
    expect(botDrafts.get(botDraftTarget)).toBe("keep bot draft across resize");
    act(() => renderer.unmount());
  });

  it("leaves Bot chat back to the native bar (no in-content back props) and ignores a stale onDismissed after re-pushing the same terminal", () => {
    const { renderer } = renderShell();

    // Open a Bot while on the Inbox tab: the system back button (pinned native bar) returns, so the page gets no
    // in-content back props (SIGO-664).
    expect(accountHome(renderer).props.tab).toBe("inbox");
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)(
        { environmentId: "env-1", botId: "bot-from-inbox" },
        "MacBook",
        true,
      ),
    );
    expect(botChat(renderer)?.props).not.toHaveProperty("backLabel");
    expect(botChat(renderer)?.props).not.toHaveProperty("onBack");

    // Push a terminal on top of the Bot (system back to the Bot).
    const ref = { environmentId: "env-1", coreId: "core-1", address: "t-same" };
    act(() =>
      (botChat(renderer)?.props.onOpenTerminal as (...args: unknown[]) => void)(ref, "Same Term"),
    );

    // Capture the first terminal's native onDismissed, pop it, then immediately re-push the exact same terminal.
    const firstDismiss = screenStackItems(renderer)[2]!.props.onDismissed as () => void;
    expect(dispatchBack()).toBe(true);
    expect(terminalObserver(renderer)).toBeUndefined();

    act(() =>
      (botChat(renderer)?.props.onOpenTerminal as (...args: unknown[]) => void)(ref, "Same Term"),
    );
    expect(terminalObserver(renderer)).toBeDefined();

    // A late native onDismissed from the first terminal push must NOT pop the newly pushed terminal.
    act(() => firstDismiss());
    expect(terminalObserver(renderer)).toBeDefined();
    expect(screenStackItems(renderer)).toHaveLength(3);

    // Pop back to Inbox, switch to Bots tab, and open a Bot: still no in-content back props.
    nativeBack(renderer);
    nativeBack(renderer);
    expect(botChat(renderer)).toBeUndefined();
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)(
        { environmentId: "env-1", botId: "bot-from-bots" },
        "MacBook",
        true,
      ),
    );
    expect(botChat(renderer)?.props).not.toHaveProperty("backLabel");
    expect(botChat(renderer)?.props).not.toHaveProperty("onBack");
    act(() => renderer.unmount());
  });
});

describe("Terminal native pinned bar (SIGO-661)", () => {
  function openFromInbox(renderer: ReturnType<typeof createRoot>, address: string) {
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", address },
        true,
        "claude",
        { folder: "sigo", computer: "MacBook" },
      ),
    );
    return `terminal:${address}`;
  }

  function terminalItemHeader(renderer: ReturnType<typeof createRoot>) {
    const item = screenStackItems(renderer)[1];
    if (!item) throw new Error("Terminal stack item missing");
    return stackItemHeader(renderer.container, item.props.screenId as string);
  }

  function centerText(renderer: ReturnType<typeof createRoot>) {
    const center = headerSubviews(terminalItemHeader(renderer), "ScreenStackHeaderCenterView")[0];
    const title = createRoot({ textComponentTypes: ["Text"] });
    act(() => title.render((center?.props as { children: never }).children));
    const text = findAllText(title).join("");
    act(() => title.unmount());
    return text;
  }

  it("declares a standard bar laid out above the terminal from the first frame, with the system back to Inbox", () => {
    const { renderer } = renderShell();
    openFromInbox(renderer, "t-bar");
    const header = terminalItemHeader(renderer);
    expect(header).toMatchObject({ hidden: false, title: "claude", largeTitle: false });
    // Content laid out below the bar so the PTY grid is measured once, never under a translucent bar.
    expect(header.translucent).toBe(false);
    // System back button (titled by the root item "Inbox"), not a custom leading item.
    expect(header.headerLeftBarButtonItems).toBeUndefined();
    expect(header.hideBackButton).toBeUndefined();
    expect(screenStackItems(renderer)[0]?.props.headerConfig).toEqual({
      hidden: true,
      title: "Inbox",
    });
    expect(centerText(renderer)).toContain("sigo · MacBook");
    // The observer gets the same description to extend with More; it no longer draws a back button.
    expect(terminalObserver(renderer)?.props.pageHeader).toMatchObject({
      title: "claude",
      contentBehindBar: false,
    });
    act(() => renderer.unmount());
  });

  it("hands Chat view the header with the view switch and no in-content header on phone", () => {
    mocks.projectionChatAvailable = true;
    const { renderer } = renderShell();
    openFromInbox(renderer, "t-chat-bar");
    const chat = terminalChat(renderer);
    expect(chat?.props.header).toBeUndefined();
    const pageHeader = chat?.props.pageHeader as { title: string; titleView: unknown };
    expect(pageHeader.title).toBe("claude");
    const title = createRoot({ textComponentTypes: ["Text"] });
    act(() => title.render(pageHeader.titleView as never));
    expect(
      title.container.queryAll((node) => node.props.testID === "terminal-view-menu"),
    ).toHaveLength(1);
    act(() => title.unmount());
    act(() => renderer.unmount());
  });
});

describe("iPad split native pinned bars (SIGO-663)", () => {
  function splitShell() {
    mocks.splitLayout = { split: true, sidebarWidth: 340 };
    return renderShell();
  }

  function openTerminal(renderer: ReturnType<typeof createRoot>, address: string) {
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", address },
        true,
        "claude",
        { folder: "sigo", computer: "MacBook" },
      ),
    );
  }

  function detailItem(renderer: ReturnType<typeof createRoot>, prefix: string) {
    const item = screenStackItems(renderer).find((node) =>
      String(node.props.screenId).startsWith(prefix),
    );
    if (!item) throw new Error(`${prefix} detail item missing`);
    return item;
  }

  it("pins a large-title Inbox bar over the sidebar and an empty bar over Select a terminal", () => {
    const { renderer } = splitShell();
    expect(stackItemHeader(renderer.container, "sidebar")).toMatchObject({
      hidden: false,
      title: "Inbox",
      largeTitle: true,
    });
    // The sidebar pages refine the column bar (search, filter, Settings) through the slot.
    const sidebarItem = screenStackItems(renderer).find(
      (item) => item.props.screenId === "sidebar",
    );
    expect(sidebarItem?.queryAll((node) => node.type === "MockAccountHome")).toHaveLength(1);

    const empty = stackItemHeader(renderer.container, "detail-empty");
    expect(empty).toMatchObject({ hidden: false, largeTitle: false, hideBackButton: true });
    expect(
      renderer.container.queryAll((node) => node.props.testID === "split-detail-empty").length,
    ).toBeGreaterThan(0);
    act(() => renderer.unmount());
  });

  it("pins the phone Terminal description over the detail column without a back button", () => {
    const { renderer } = splitShell();
    openTerminal(renderer, "t-split-bar");
    const header = detailItem(renderer, "terminal").props.headerConfig as Record<string, unknown>;
    expect(header).toMatchObject({
      hidden: false,
      title: "claude",
      largeTitle: false,
      hideBackButton: true,
      translucent: false,
    });
    expect(header.headerLeftBarButtonItems).toBeUndefined();
    // The observer extends the same description with More instead of drawing an in-content header.
    expect(terminalObserver(renderer)?.props.pageHeader).toMatchObject({
      title: "claude",
      contentBehindBar: false,
    });
    expect(
      renderer.container.queryAll((node) => node.props.testID === "split-detail-empty"),
    ).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("hands Chat view its native bar description in the detail column instead of an in-content header", () => {
    mocks.projectionChatAvailable = true;
    const { renderer } = splitShell();
    openTerminal(renderer, "t-split-chat");
    const chat = terminalChat(renderer);
    expect(chat?.props.header).toBeUndefined();
    expect(chat?.props.pageHeader).toMatchObject({ title: "claude" });
    act(() => renderer.unmount());
  });

  it("pins the Bot chat bar over the detail column without a back button", () => {
    const { renderer } = splitShell();
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)(
        { environmentId: "env-1", botId: "bot-7" },
        "MacBook",
        true,
      ),
    );
    expect(detailItem(renderer, "bot").props.headerConfig).toMatchObject({
      hidden: false,
      title: "Bot",
      hideBackButton: true,
    });
    act(() => renderer.unmount());
  });
});
