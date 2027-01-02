import { act, createElement, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stackItemHeader } from "./page-header/testing.ts";
import { botDrafts, terminalDrafts, terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalLink } from "./terminal-link.ts";
import {
  accountHome,
  botChat,
  dispatchBack,
  nativeBack,
  renderShell,
  screenStackItems,
  screenStacks,
  terminalObserver,
} from "./test/sigo-shell-harness.tsx";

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

vi.mock("react-native-svg", async () => (await import("./test/bot-chat.tsx")).svgMock());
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

vi.mock("./account/parked-accounts.ts", () => ({ parkedOwner: async () => undefined }));
vi.mock("./account/switch-account.ts", () => ({ useSwitchAccount: () => ({}) }));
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

vi.mock("./lending/lending-host.tsx", () => ({
  LendingHost: ({ children }: { children: unknown }) => children,
}));
vi.mock("./inbox/use-now.ts", () => ({ useNow: () => 1_000 }));

vi.mock("./inbox/quick-reply.tsx", () => ({
  QuickReply: "QuickReply",
}));

vi.mock("./account/add-device.ts", () => ({
  addThisPhone: vi.fn(),
}));

vi.mock("./account/service-choice.ts", () => ({
  loadServiceChoice: () => SERVICE,
  officialService: undefined,
}));

vi.mock("./security/access-scopes.ts", () => ({
  bindMobileAccessQueries: vi.fn(),
  clearMobileEnvironment: vi.fn(),
  mobileAccess: { listen: () => () => undefined },
  restoreMobileAccessFences: vi.fn(),
}));

vi.mock("./ui/index.ts", async () => ({
  ...(await import("./ui/foundation/columnWidth.ts")),
  AgentMark: "AgentMark",
  EmptyArt: "EmptyArt",
  PageTitle: "PageTitle",
  Button: "Button",
  Callout: "Callout",
  Card: "Card",
  ChatSettingsSheet: "ChatSettingsSheet",
  EmptyState: "EmptyState",
  FormScrollView: "FormScrollView",
  GlassIconButton: "GlassIconButton",
  Icon: "Icon",
  IconButton: "IconButton",
  Menu: "Menu",
  Sheet: "Sheet",
  supportsLiquidGlass: () => false,
  useSheet: () => ({ present: vi.fn(), dismiss: vi.fn(), cancel: vi.fn() }),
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
  relayConnectionFor: () => ({ stream: vi.fn(), access: undefined }),
  reconnectMobileEnvironment: vi.fn(),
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

vi.mock("./bots/bot-conversations-screen.tsx", () => ({
  BotConversationsScreen: "MockBotConversationsScreen",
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

vi.mock("./terminal-panes.tsx", () => ({
  useTerminalPanes: () => ({}),
}));

vi.mock("./terminal-changes.tsx", () => ({
  useTerminalChanges: () => ({}),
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

describe("MobileScreen native push/pop transitions & swipe-back (SIGO-616)", () => {
  it("titles the Bot chat system back button with the source root page (Inbox or Bots)", () => {
    const { renderer } = renderShell();
    const openBot = () =>
      act(() =>
        (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)({
          environmentId: "env-1",
          botId: "bot-1",
        }),
      );
    // Opened from an Inbox Bot row: the hidden root header carries `Inbox` as the system back title.
    openBot();
    let [rootItem, botItem] = screenStackItems(renderer);
    expect(rootItem?.props.headerConfig).toEqual({ hidden: true, title: "Terminals" });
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
    // the first pushed detail gets the system back title "Terminals" or "Bots".
    expect(rootItem.props.headerConfig).toEqual({ hidden: true, title: "Terminals" });
    expect(rootItem.props.gestureEnabled).toBe(false);
    expect(rootItem.props.fullScreenSwipeEnabled).toBe(false);

    // Push Bot, then Terminal on top of Bot: 3 native ScreenStackItems mounted simultaneously.
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    expect(screenStackItems(renderer)[0]?.props.headerConfig).toEqual({
      hidden: true,
      title: "Bots",
    });
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)({
        environmentId: "env-1",
        botId: "bot-1",
      }),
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
    expect(terminalItem.props.headerConfig).toMatchObject({ hidden: false });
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
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)({
        environmentId: "env-1",
        botId: "bot-1",
      }),
    );
    const ref = { environmentId: "env-1", coreId: "core-1", terminalId: "t-swipe" };
    const link = terminalLink(SERVICE, ref);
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
    expect(dispatchBack(mocks.backHandlers)).toBe(true);
    expect(screenStackItems(renderer)).toHaveLength(1);
    expect(botChat(renderer)).toBeUndefined();
    expect(mocks.botUnmounts).toBe(1);
    act(() => dismissBot());
    expect(screenStackItems(renderer)).toHaveLength(1);
    expect(accountHome(renderer).props.tab).toBe("bots");
    act(() => renderer.unmount());
  });

  it("goes back from a conversation to the list and to Main, by swipe, by hardware Back, and by Back on an iPad", () => {
    const { renderer, rerender } = renderShell();
    const botRef = { environmentId: "env-1", botId: "bot-42" };
    act(() => (accountHome(renderer).props.onOpenBot as (ref: object) => void)(botRef));
    const list = () =>
      renderer.container.queryAll((node) => node.type === "MockBotConversationsScreen")[0];
    act(() => (botChat(renderer)?.props.routes as { openList: () => void }).openList());
    expect(list()?.props).toMatchObject({ ...botRef, active: true });
    expect(botChat(renderer)?.props.active).toBe(false);
    act(() => (list()?.props.onOpen as (id: string) => void)("side_a"));
    expect(screenStackItems(renderer)).toHaveLength(4);
    nativeBack(renderer);
    expect(list()?.props.active).toBe(true);
    expect(dispatchBack(mocks.backHandlers)).toBe(true);
    expect(list()).toBeUndefined();
    expect(botChat(renderer)?.props.active).toBe(true);

    // What is open on an iPad has a stack of its own, with the system Back over its first page.
    act(() => (botChat(renderer)?.props.routes as { openList: () => void }).openList());
    mocks.splitLayout = { split: true, sidebarWidth: 340 };
    rerender();
    expect(accountHome(renderer).props.selectedBot).toEqual(botRef);
    const key = screenStackItems(renderer).find(({ props }) =>
      String(props.screenId).startsWith("bot-conversations:"),
    )?.props.screenId as string;
    expect(stackItemHeader(renderer.container, key).hideBackButton).toBeUndefined();
    nativeBack(renderer);
    expect(list()).toBeUndefined();
    expect(botChat(renderer)?.props.active).toBe(true);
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
    const botDraftTarget = {
      serviceOrigin: SERVICE.origin,
      environmentId: botRef.environmentId,
      botId: botRef.botId,
    };
    botDrafts.set(botDraftTarget, "keep bot draft across resize");

    mocks.splitLayout = { split: true, sidebarWidth: 340 };
    rerender();
    expect(screenStacks(renderer)).toHaveLength(2);
    expect(botChat(renderer)?.props.botId).toBe("bot-42");
    expect(accountHome(renderer).props.selectedBot).toEqual(botRef);
    expect(botDrafts.get(botDraftTarget)).toBe("keep bot draft across resize");

    mocks.splitLayout = { split: false };
    rerender();
    expect(screenStacks(renderer)).toHaveLength(1);
    expect(screenStackItems(renderer)).toHaveLength(2);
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
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)({
        environmentId: "env-1",
        botId: "bot-from-inbox",
      }),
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
    expect(dispatchBack(mocks.backHandlers)).toBe(true);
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
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)({
        environmentId: "env-1",
        botId: "bot-from-bots",
      }),
    );
    expect(botChat(renderer)?.props).not.toHaveProperty("backLabel");
    expect(botChat(renderer)?.props).not.toHaveProperty("onBack");
    act(() => renderer.unmount());
  });
});
