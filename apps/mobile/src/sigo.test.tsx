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
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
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

vi.mock("./spaces/space-join-sheet.tsx", () => ({
  SpaceJoinSheet: "SpaceJoinSheet",
}));

vi.mock("./environment/relay.ts", () => ({
  relayConnectionFor: () => ({ post: vi.fn(), stream: vi.fn(), access: undefined }),
  reconnectMobileEnvironment: vi.fn(),
}));

vi.mock("./environment/environment-projection.ts", () => ({
  useEnvironmentProjection: () => ({
    state: { refusal: undefined },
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

import { MobileScreen } from "./sigo.tsx";
import { terminalDrafts, terminalDraftTargetFromLink } from "./terminal-drafts.ts";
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
});

afterEach(() => {
  terminalDrafts.clearAll();
});

describe("MobileScreen navigation stack (SIGO-615)", () => {
  it("never renders Back to terminal header on Home and unmounts TerminalScreen on pop while keeping drafts", () => {
    const { renderer } = renderShell();
    expect(accountHome(renderer).props.tab).toBe("inbox");
    expect(terminalObserver(renderer)).toBeUndefined();

    // Open terminal from Projects tab and save a draft in memory.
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
    expect(terminalObserver(renderer)?.props.backLabel).toBe("Back to Projects");
    terminalDrafts.set(target, "terminal", "git status");

    // Pop back: TerminalScreen unmounts completely, Home returns to Projects without any Back to terminal bar.
    act(() => (terminalObserver(renderer)?.props.onBack as () => void)());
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
    expect(terminalObserver(renderer)?.props.backLabel).toBe("Back to Bot");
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

  it("supports explicit Inbox jump from Chat RequestCard and Projects jump from connection banner", () => {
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

    // In terminal view, TerminalConnectionBanner "Back to Projects" calls onSpaces -> clears stack and switches to Projects.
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
    expect(terminalObserver(renderer)?.props.title).toBe("Old");

    // Foreground deep link replaces stack and sets root tab to Inbox.
    const incoming = terminalLink(SERVICE, "env-2", {
      environmentId: "env-2",
      coreId: "core-2",
      address: "t-new",
    });
    act(() => {
      for (const listener of mocks.urlListeners) listener({ url: incoming.href });
    });
    expect(terminalObserver(renderer)?.props.title).toBe("t-new");
    expect(terminalObserver(renderer)?.props.backLabel).toBe("Back to Inbox");

    // Incoming Bot push replaces stack and sets root tab to Bots.
    act(() =>
      mocks.pushHandler?.({
        service: SERVICE,
        bot: { environmentId: "env-3", botId: "bot-9", botName: "Helper" },
      }),
    );
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(botChat(renderer)?.props.botId).toBe("bot-9");
    expect(dispatchBack()).toBe(true);
    expect(botChat(renderer)).toBeUndefined();
    expect(accountHome(renderer).props.tab).toBe("bots");
    act(() => renderer.unmount());
  });

  it("preserves active terminal and bot selection across narrow <-> iPad split breakpoint changes", () => {
    const { renderer, rerender } = renderShell();
    const ref = { environmentId: "env-1", coreId: "core-1", address: "t-split" };
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        ref,
        true,
        "Split Term",
      ),
    );
    expect(terminalObserver(renderer)?.props.tablet).toBe(false);
    expect(mocks.observerMounts).toBe(1);

    // Resize to iPad split: same Terminal stays mounted without remounting, tablet=true, selected highlighted.
    mocks.splitLayout = { split: true, sidebarWidth: 340 };
    rerender();
    expect(terminalObserver(renderer)?.props.tablet).toBe(true);
    expect(accountHome(renderer).props.selected).toEqual(ref);
    expect(mocks.observerMounts).toBe(1);
    expect(mocks.observerUnmounts).toBe(0);
    expect(findAllText(renderer).join(" ")).not.toContain("Back to terminal");

    // Resize back to narrow: same Terminal stays active and phone back button returns.
    mocks.splitLayout = { split: false };
    rerender();
    expect(terminalObserver(renderer)?.props.tablet).toBe(false);
    expect(mocks.observerMounts).toBe(1);
    expect(mocks.observerUnmounts).toBe(0);
    expect(findAllText(renderer).join(" ")).not.toContain("Back to terminal");
    act(() => renderer.unmount());
  });
});
