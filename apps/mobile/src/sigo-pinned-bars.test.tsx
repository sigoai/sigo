import { act, createElement, useEffect, useRef, type ReactNode } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePageHeader } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import {
  barItem,
  headerSubviews,
  titleIn,
  menuRows,
  pressMenuRow,
  stackItemHeader,
} from "./page-header/testing.ts";
import { botDrafts, terminalDrafts } from "./terminal-drafts.ts";
import {
  accountHome,
  renderShell,
  screenStackItems,
  terminalChat,
  terminalObserver,
} from "./test/sigo-shell-harness.tsx";

const SERVICE = new URL("https://sigo.example");

interface MockState {
  urlListeners: ((event: { url: string }) => void)[];
  backHandlers: { handler: () => boolean; active: boolean }[];
  splitLayout: { split: false } | { split: true; sidebarWidth: number };
  pushHandler: ((push: unknown) => void) | undefined;
  projectionChatAvailable: boolean;
  dimensions: { width: number; height: number };
  keyboardVisible: boolean;
  /** Terminal addresses a fresh directory lists for `core-1`; `undefined` while no directory is ready. */
  projectionAddresses: string[] | undefined;
  layoutTabs: { id: string; name: string; root: unknown }[];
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
  dimensions: { width: 390, height: 844 },
  keyboardVisible: false,
  projectionAddresses: undefined,
  layoutTabs: [],
  observerMounts: 0,
  observerUnmounts: 0,
  botMounts: 0,
  botUnmounts: 0,
}));

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  FlatList: "FlatList",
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
  useWindowDimensions: () =>
    mocks.splitLayout.split ? { width: 1024, height: 844 } : mocks.dimensions,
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
  useKeyboardVisible: () => mocks.keyboardVisible,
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
  ...(await import("./ui/foundation/readingColumn.ts")),
  AgentMark: "AgentMark",
  ChangeBones: "ChangeBones",
  EmptyArt: "EmptyArt",
  PageTitle: "PageTitle",
  ChoiceSheet: ({ beforeOptions, ...props }: { beforeOptions?: ReactNode }) =>
    createElement("ChoiceSheet", props, beforeOptions),
  Segmented: "Segmented",
  Sheet: "Sheet",
  SheetHeader: "SheetHeader",
  SheetScrollView: "SheetScrollView",
  Spinner: "Spinner",
  TerminalKeyBar: "TerminalKeyBar",
  useCopy: () => ({ copy: vi.fn(), isCopied: () => false, error: null }),
  useSheet: () => {
    const request = useRef<((outcome: unknown) => void) | undefined>(undefined);
    return {
      present: () =>
        new Promise((resolve) => {
          request.current = resolve;
        }),
      confirm: (value: unknown) => {
        request.current?.({ status: "confirmed", value });
        request.current = undefined;
      },
    };
  },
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

vi.mock("./environment/relay.ts", () => {
  const connection = { stream: vi.fn(), access: undefined };
  return { relayConnectionFor: () => connection, reconnectMobileEnvironment: vi.fn() };
});

vi.mock("./account/use-computer-layouts.ts", () => ({
  useComputerLayouts: () => ({
    views: [{ value: { spaces: [{ id: "space-1", tabs: mocks.layoutTabs }] } }],
  }),
}));

vi.mock("./files-channel.ts", () => ({
  filesClientFor: () => ({
    openRoot: async () => ({ handle: "root-1", kind: "git" }),
    watchChanges: async (_root: string, publish: (snapshot: unknown) => void) => {
      publish({ isGitRepo: true, entries: [], summary: { fileCount: 0 } });
      return () => {};
    },
  }),
}));

vi.mock("./environment/environment-projection.ts", () => ({
  useEnvironmentProjection: () => ({
    state: mocks.projectionAddresses
      ? {
          refusal: undefined,
          phase: "ready",
          projection: {
            machines: [],
            directory: {
              environmentId: "env-1",
              name: "",
              cores: [
                {
                  coreId: "core-1",
                  name: "",
                  terminals: mocks.projectionAddresses.map((terminalId) => ({
                    terminalId,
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

vi.mock("./terminal-observer.tsx", async () => {
  const { useObserverControls } = await import("./terminal-observer-controls.tsx");
  const { TerminalToolsMenu } = await import("./terminal-tools-menu.tsx");
  return {
    TerminalObserver: (props: Parameters<typeof useObserverControls>[0]) => {
      const { tools } = useObserverControls(props, {
        finishHeld: async () => undefined,
        status: "observing",
        draft: "",
        canRead: true,
        inputSurface: { messageBoxOpen: false },
      } as unknown as Parameters<typeof useObserverControls>[1]);
      useEffect(() => {
        mocks.observerMounts += 1;
        return () => {
          mocks.observerUnmounts += 1;
        };
      }, []);
      return createElement(
        "MockTerminalObserver",
        { ...props },
        tools.sheet,
        props.headerHidden && createElement(TerminalToolsMenu, { tools }),
      );
    },
  };
});

vi.mock("./terminal-chat.tsx", () => ({
  hasChatSource: () => mocks.projectionChatAvailable,
  TerminalChat: (props: Record<string, unknown>) => {
    usePageHeader(props.pageHeader as PageHeader);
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
  mocks.dimensions = { width: 390, height: 844 };
  mocks.keyboardVisible = false;
  mocks.projectionAddresses = undefined;
  mocks.layoutTabs = [];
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

const pageHeader = (page: { props: Record<string, unknown> } | undefined) =>
  page?.props.pageHeader as PageHeader;

describe("Terminal native pinned bar (SIGO-661)", () => {
  function openFromInbox(renderer: ReturnType<typeof createRoot>, terminalId: string) {
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", terminalId },
        "claude",
        { folder: "sigo", computer: "MacBook" },
      ),
    );
    return `terminal:${terminalId}`;
  }

  function terminalItemHeader(renderer: ReturnType<typeof createRoot>, index = 1) {
    const item = screenStackItems(renderer)[index];
    if (!item) throw new Error("Terminal stack item missing");
    return stackItemHeader(renderer.container, item.props.screenId as string);
  }

  function barTitle(renderer: ReturnType<typeof createRoot>, index = 1) {
    const header = terminalItemHeader(renderer, index);
    const left = headerSubviews(header, "ScreenStackHeaderLeftView")[0];
    return titleIn((left?.props as { children: ReactNode }).children);
  }

  it("declares a standard bar laid out above the terminal from the first frame, with the system back to Inbox", () => {
    const { renderer } = renderShell();
    openFromInbox(renderer, "t-bar");
    const header = terminalItemHeader(renderer);
    // The name stands beside the back button, so the title in the middle is empty.
    expect(header).toMatchObject({ hidden: false, title: "", largeTitle: false });
    // Content laid out below the bar so the PTY grid is measured once, never under a translucent bar.
    expect(header.translucent).toBe(false);
    // The system back chevron is kept, without its title or a custom leading item.
    expect(header.headerLeftBarButtonItems).toBeUndefined();
    expect(header.hideBackButton).toBeUndefined();
    expect(header.backTitleVisible).toBe(false);
    expect(screenStackItems(renderer)[0]?.props.headerConfig).toEqual({
      hidden: true,
      title: "Terminals",
    });
    expect(barTitle(renderer)).toMatchObject({
      title: "claude",
      subtitle: "repo · MacBook",
    });
    // The observer gets the shared description and has no Chat option for a shell.
    expect(terminalObserver(renderer)?.props.viewSwitch).toBeUndefined();
    expect(renderer.container.queryAll((node) => node.type === "Segmented")).toHaveLength(0);
    const more = barItem(header, "More");
    expect(menuRows(more)).toEqual([{ title: "Changes", checked: undefined }]);
    expect(more).toMatchObject({
      menu: {
        items: [
          { type: "action", title: "Changes" },
          { type: "submenu", items: [{ title: "Copy link" }] },
        ],
      },
    });
    const { leadingView, contentBehindBar } = pageHeader(terminalObserver(renderer));
    expect(titleIn(leadingView)).toMatchObject({ title: "claude" });
    expect(contentBehindBar).toBe(false);
    act(() => renderer.unmount());
  });

  it("defaults to Chat, switches via More, and remembers the preferred view per terminal", async () => {
    mocks.projectionChatAvailable = true;
    const { renderer } = renderShell();
    openFromInbox(renderer, "t-chat-bar");
    const header = terminalItemHeader(renderer);
    expect(header).toMatchObject({ backTitleVisible: false });
    expect(barTitle(renderer)).toMatchObject({
      title: "claude",
      subtitle: "repo · MacBook",
    });
    const more = barItem(header, "More");
    if (more?.type !== "menu") throw new Error("Missing native Chat More menu");
    expect(menuRows(more)).toEqual([{ title: "Changes", checked: undefined }]);
    const group = more.menu.items[0];
    expect(group).toMatchObject({
      type: "submenu",
      displayInline: true,
      singleSelection: true,
      preferredElementSize: "medium",
      items: [
        { title: "Terminal", state: "off", icon: { type: "sfSymbol", name: "terminal" } },
        { title: "Chat", state: "on", icon: { type: "sfSymbol", name: "bubble.left" } },
      ],
    });
    if (group?.type !== "submenu") throw new Error("Missing native view selection");
    const [terminal, chat] = group.items;
    act(() => chat?.type === "action" && chat.onPress());
    expect(terminalChat(renderer)).toBeDefined();
    act(() => terminal?.type === "action" && terminal.onPress());

    expect(terminalObserver(renderer)).toBeDefined();
    expect(barTitle(renderer)).toMatchObject({
      title: "claude",
      subtitle: "repo · MacBook",
    });
    const terminalMore = barItem(terminalItemHeader(renderer), "More");
    expect(terminalMore?.type === "menu" && terminalMore.menu.items[0]).toMatchObject({
      items: [
        { type: "action", title: "Terminal", state: "on" },
        { type: "action", title: "Chat", state: "off" },
      ],
    });
    act(() => renderer.unmount());

    const reopened = renderShell().renderer;
    openFromInbox(reopened, "t-chat-bar");
    expect(terminalObserver(reopened)).toBeDefined();
    act(() => reopened.unmount());

    const another = renderShell().renderer;
    openFromInbox(another, "t-other");
    expect(terminalChat(another)).toBeDefined();
    act(() => another.unmount());
  });

  it("shows live counts and pushes Changes above Chat when a single-pane tab has another tab", async () => {
    mocks.projectionChatAvailable = true;
    mocks.projectionAddresses = ["t-first", "t-second"];
    mocks.layoutTabs = mocks.projectionAddresses.map((address) => ({
      id: address,
      name: address,
      root: { id: address, type: "block", content: { terminal: address } },
    }));
    const { renderer } = renderShell();
    await act(async () => void openFromInbox(renderer, "t-first"));
    const more = barItem(terminalItemHeader(renderer), "More");
    expect(more).toMatchObject({
      menu: {
        items: [
          { type: "submenu" },
          { title: "Changes", subtitle: "0 files" },
          { title: "Other terminals", subtitle: "1" },
          {
            type: "submenu",
            items: [{ title: "Copy link" }, { title: "Copy ID for an agent", subtitle: "t-first" }],
          },
        ],
      },
    });
    act(() => pressMenuRow(more, "Changes"));
    expect(screenStackItems(renderer)).toHaveLength(3);
    expect(barTitle(renderer, 2)).toMatchObject({ title: "claude" });
    expect(terminalChat(renderer)).toBeDefined();
    act(() => screenStackItems(renderer)[2]?.props.onDismissed());
    expect(screenStackItems(renderer)).toHaveLength(2);
    expect(terminalChat(renderer)).toBeDefined();
    act(() => renderer.unmount());
  });

  it("offers the compact More trigger in Chat when the landscape keyboard hides the bar", async () => {
    mocks.projectionChatAvailable = true;
    mocks.dimensions = { width: 844, height: 390 };
    mocks.keyboardVisible = true;
    const { renderer } = renderShell();
    openFromInbox(renderer, "t-compact-chat");
    expect(terminalItemHeader(renderer).hidden).toBe(true);
    const [more] = renderer.container.queryAll(
      (node) => node.type === "GlassIconButton" && node.props.testID === "terminal-more-button",
    );
    const [segment] = renderer.container.queryAll((node) => node.type === "Segmented");
    expect(more).toBeDefined();
    act(() => more?.props.onPress());
    await act(async () => segment?.props.onChange("terminal"));
    expect(terminalObserver(renderer)?.props.headerHidden).toBe(true);
    const [terminalMore] = renderer.container.queryAll(
      (node) => node.type === "GlassIconButton" && node.props.testID === "terminal-more-button",
    );
    const [terminalSegment] = renderer.container.queryAll((node) => node.type === "Segmented");
    expect(terminalMore).toBeDefined();
    act(() => terminalMore?.props.onPress());
    await act(async () => terminalSegment?.props.onChange("chat"));
    expect(terminalChat(renderer)).toBeDefined();
    act(() => renderer.unmount());
  });
});

describe("iPad split native pinned bars (SIGO-663)", () => {
  function splitShell() {
    mocks.splitLayout = { split: true, sidebarWidth: 340 };
    return renderShell();
  }

  function openTerminal(renderer: ReturnType<typeof createRoot>, terminalId: string) {
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", terminalId },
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

  it("shows the tabs of the phone in the list column and an empty bar over the calm page", () => {
    const { renderer } = splitShell();
    // The list column is the phone's own first page, so it brings its own bars.
    const [list] = renderer.container.queryAll((node) => node.props.testID === "split-sidebar");
    expect(list?.queryAll((node) => node.type === "MockAccountHome")).toHaveLength(1);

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
      title: "",
      largeTitle: false,
      hideBackButton: true,
      translucent: false,
    });
    expect(header.headerLeftBarButtonItems).toBeUndefined();
    // The observer extends the same description with More instead of drawing an in-content header.
    const { leadingView, contentBehindBar } = pageHeader(terminalObserver(renderer));
    expect(titleIn(leadingView)).toMatchObject({ title: "claude" });
    expect(contentBehindBar).toBe(false);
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
    expect(titleIn(pageHeader(chat).leadingView)).toMatchObject({ title: "claude" });
    expect(pageHeader(chat).right).toMatchObject([{ kind: "menu", accessibilityLabel: "More" }]);
    act(() => renderer.unmount());
  });

  it("pins the Bot chat bar over the detail column without a back button", () => {
    const { renderer } = splitShell();
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)({
        environmentId: "env-1",
        botId: "bot-7",
      }),
    );
    expect(detailItem(renderer, "bot").props.headerConfig).toMatchObject({
      hidden: false,
      title: "Bot",
      hideBackButton: true,
    });
    act(() => renderer.unmount());
  });
});
