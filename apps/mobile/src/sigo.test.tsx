import { act, createElement, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type { PageHeader } from "./page-header/page-header.ts";
import { titleIn } from "./page-header/testing.ts";
import { chooseTerminalView } from "./storage/preferences-storage.ts";
import { visitChat } from "./terminal-chat-visit.ts";
import { botDrafts, terminalDrafts, terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalLink } from "./terminal-link.ts";
import {
  accountHome,
  botChat,
  dispatchBack,
  findAllText,
  nativeBack,
  renderShell,
  screenStackItems,
  screenStacks,
  terminalChat,
  terminalObserver,
} from "./test/sigo-shell-harness.tsx";

const SERVICE = new URL("https://sigo.example");

interface MockState {
  signedIn: boolean;
  urlListeners: ((event: { url: string }) => void)[];
  backHandlers: { handler: () => boolean; active: boolean }[];
  splitLayout: { split: false } | { split: true; sidebarWidth: number };
  pushHandler: ((push: unknown) => void | Promise<void>) | undefined;
  owner: ((service: URL, environmentId: string) => Promise<object | undefined>) & Mock;
  switchTo: ((to: object) => Promise<void>) & Mock;
  projectionChatAvailable: boolean;
  /** The computer has not answered yet. */
  projectionLoading: boolean;
  /** Terminal addresses a fresh directory lists for `core-1`; `undefined` while no directory is ready. */
  projectionAddresses: string[] | undefined;
  observerMounts: number;
  observerUnmounts: number;
  botMounts: number;
  botUnmounts: number;
  notificationPrewarm: (service: URL, environmentId: string) => void;
  saveService: (service: URL) => boolean;
  probeService: (service: URL) => Promise<unknown>;
  alert: (title: string, message?: string, buttons?: AlertButton[]) => void;
}

interface AlertButton {
  text: string;
  onPress?: () => void;
}

const mocks = vi.hoisted((): MockState => ({
  signedIn: true,
  urlListeners: [],
  backHandlers: [],
  splitLayout: { split: false },
  pushHandler: undefined,
  owner: vi.fn(async () => undefined),
  switchTo: vi.fn(async () => undefined),
  projectionChatAvailable: false,
  projectionLoading: false,
  projectionAddresses: undefined,
  observerMounts: 0,
  observerUnmounts: 0,
  botMounts: 0,
  botUnmounts: 0,
  notificationPrewarm: vi.fn(),
  saveService: vi.fn(() => true),
  probeService: vi.fn(),
  alert: vi.fn(),
}));

vi.mock("react-native", () => ({
  Alert: { alert: mocks.alert },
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

vi.mock("./account/parked-accounts.ts", () => ({ parkedOwner: mocks.owner }));
vi.mock("./account/switch-account.ts", () => ({
  useSwitchAccount: () => ({ switchTo: mocks.switchTo, switching: false }),
}));
vi.mock("./account/use-service-choice.ts", () => ({
  useServiceChoice: () => ({
    service: SERVICE,
    choose: mocks.saveService,
  }),
}));

vi.mock("./app-signals.ts", () => ({
  AppSignalsContext: ({ children }: { children: ReactNode }) => children,
  createAppSignals: () => ({ attach: () => () => undefined }),
  useForeground: () => ({ active: true, resume: 0 }),
  useKeyboardVisible: () => false,
  useNetworkReconnect: () => ({ online: true, reconnectEpoch: 0 }),
  usePushResponses: (_active: boolean, onPush: (push: unknown) => void | Promise<void>) => {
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
  isOfficial: () => false,
  loadServiceChoice: () => SERVICE,
  officialService: undefined,
}));

vi.mock("./account/account-api.ts", () => ({
  accountApi: (service: URL) => ({ probe: () => mocks.probeService(service) }),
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
  Field: "Field",
  FieldError: "FieldError",
  FormScrollView: "FormScrollView",
  GlassIconButton: "GlassIconButton",
  Icon: "Icon",
  IconButton: "IconButton",
  Menu: "Menu",
  Sheet: "Sheet",
  supportsLiquidGlass: () => false,
  useSheet: () => ({ present: vi.fn(), dismiss: vi.fn() }),
}));

vi.mock("./account/pair-screen.tsx", () => ({
  PairScreen: "PairScreen",
}));

vi.mock("./workspaces/task-session.tsx", () => ({ TaskSession: () => null }));
vi.mock("./workspaces/workspace-join-sheet.tsx", () => ({
  WorkspaceJoinSheet: "WorkspaceJoinSheet",
}));

vi.mock("./environment/relay.ts", () => {
  // One connection for each computer, as in the app: the Chat of a terminal belongs to it.
  const connections = new Map<string, object>();
  return {
    relayConnectionFor: (_service: URL, environmentId: string) => {
      const known = connections.get(environmentId) ?? { stream: vi.fn(), access: undefined };
      connections.set(environmentId, known);
      return known;
    },
    reconnectMobileEnvironment: vi.fn(),
    prewarmMobileNotification: mocks.notificationPrewarm,
  };
});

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
      : { refusal: undefined, ...(mocks.projectionLoading && { phase: "loading" }) },
    terminal: mocks.projectionLoading
      ? undefined
      : mocks.projectionChatAvailable
        ? { state: "live", program: { key: "claude", agent: true }, chatHook: true, cwd: "/repo" }
        : { state: "live", program: { key: "shell", agent: false }, chatHook: false, cwd: "/repo" },
    reconnectNow: vi.fn(),
  }),
}));

vi.mock("./account/account-home.tsx", () => ({
  AccountHome: (props: Record<string, unknown>) => {
    const onSignedIn = props.onSignedIn as (signedIn: boolean) => void;
    useEffect(() => {
      onSignedIn(mocks.signedIn);
    }, [onSignedIn]);
    return createElement("MockAccountHome", props);
  },
}));

vi.mock("./explainers/explainer-screen.tsx", () => ({
  MobileExplainerScreen: (props: Record<string, unknown>) =>
    createElement("MockExplainerScreen", props),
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

vi.mock("./terminal-tools-menu.tsx", () => ({
  useTerminalTools: () => ({
    open: vi.fn(),
    testID: "terminal-more",
    sheet: null,
    feedback: null,
    barItem: { kind: "menu", accessibilityLabel: "More", actions: [] },
  }),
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
  mocks.signedIn = true;
  mocks.urlListeners.length = 0;
  mocks.backHandlers.length = 0;
  mocks.splitLayout = { split: false };
  mocks.pushHandler = undefined;
  mocks.projectionChatAvailable = false;
  mocks.projectionLoading = false;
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

it("opens only a decision on the selected Service's Web origin after sign-in", async () => {
  mocks.signedIn = false;
  vi.mocked(mocks.probeService).mockResolvedValue({
    ok: true,
    metadata: { web: "https://bots.example" },
  });
  const ref = { environmentId: "01234567-89ab-cdef-0123-456789abcdef", botId: "iris" };
  const { renderer } = renderShell({
    destination: {
      kind: "bot",
      origin: "https://bots.example",
      ref,
      place: { decision: "first" },
    },
    fromLink: true,
  });
  expect(botChat(renderer)).toBeUndefined();
  mocks.signedIn = true;
  await act(async () => accountHome(renderer).props.onSignedIn(true));
  await vi.waitFor(() => expect(botChat(renderer)?.props.decision).toBe("first"));
  const receive = (url: string) =>
    act(async () => mocks.urlListeners.forEach((listener) => listener({ url })));
  const path = `/computers/${ref.environmentId}/bots/iris?decision=second`;
  await receive("https://other.example" + path);
  expect(botChat(renderer)?.props.decision).toBe("first");
  await receive("https://bots.example" + path);
  await vi.waitFor(() => expect(botChat(renderer)?.props.decision).toBe("second"));
});

describe("Workspace join link to another Service (SIGO-1262)", () => {
  const other = new URL("https://evil.example");
  const link = `sigo://join/inv_secret-1?service=${other.origin}`;
  const usable = { ok: true, providers: ["github"], metadata: {} };
  const sheet = (renderer: ReturnType<typeof renderShell>["renderer"]) =>
    renderer.container.queryAll((el) => el.type === "WorkspaceJoinSheet")[0]?.props;
  const receive = (url: string) =>
    act(async () => mocks.urlListeners.forEach((listener) => listener({ url })));
  const press = (label: string) =>
    act(async () => {
      const buttons = vi.mocked(mocks.alert).mock.lastCall?.[2];
      buttons?.find(({ text }) => text === label)?.onPress?.();
    });

  beforeEach(() => {
    mocks.signedIn = false;
    vi.mocked(mocks.alert).mockReset();
    vi.mocked(mocks.saveService).mockReset().mockReturnValue(true);
    vi.mocked(mocks.probeService).mockReset().mockResolvedValue(usable);
  });

  it("switches only after the server is checked and the user confirms", async () => {
    let answer: (probe: unknown) => void = () => undefined;
    vi.mocked(mocks.probeService).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { renderer } = renderShell();
    await receive(link);
    expect(mocks.probeService).toHaveBeenCalledWith(other);
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.saveService).not.toHaveBeenCalled();

    await act(async () => answer(usable));
    expect(mocks.alert).toHaveBeenCalledWith(
      "Switch to evil.example?",
      expect.stringContaining("sigo.example"),
      expect.any(Array),
    );
    expect(mocks.saveService).not.toHaveBeenCalled();
    expect(sheet(renderer)?.target).toBeUndefined();

    await press("Switch server");
    expect(mocks.saveService).toHaveBeenCalledExactlyOnceWith(other);
    expect(sheet(renderer)).toMatchObject({ service: other, target: { token: "inv_secret-1" } });
    act(() => renderer.unmount());
  });

  it("stays on the current server when the user cancels", async () => {
    const { renderer } = renderShell();
    await receive(link);
    await press("Cancel");
    expect(mocks.saveService).not.toHaveBeenCalled();
    expect(sheet(renderer)?.target).toBeUndefined();
    act(() => renderer.unmount());
  });

  it("stays on the current server and says why when the address is not usable", async () => {
    vi.mocked(mocks.probeService).mockResolvedValue({ ok: false, reason: "not_sigo" });
    const { renderer } = renderShell();
    await receive(link);
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(
      "Could not open the invitation",
      "This address is not a Sigo service.",
    );
    expect(mocks.saveService).not.toHaveBeenCalled();
    expect(sheet(renderer)?.target).toBeUndefined();
    act(() => renderer.unmount());
  });

  it("says when the confirmed server could not be saved", async () => {
    vi.mocked(mocks.saveService).mockReturnValue(false);
    const { renderer } = renderShell();
    await receive(link);
    await press("Switch server");
    expect(mocks.alert).toHaveBeenLastCalledWith(
      "Could not open the invitation",
      "Could not save this server on the phone. Try again.",
    );
    expect(sheet(renderer)?.target).toBeUndefined();
    act(() => renderer.unmount());
  });

  it("asks only about the newest link when an older check finishes late", async () => {
    let answerFirst: (probe: unknown) => void = () => undefined;
    vi.mocked(mocks.probeService).mockReturnValueOnce(
      new Promise((resolve) => {
        answerFirst = resolve;
      }),
    );
    const { renderer } = renderShell();
    await receive(link);
    await receive("sigo://join/inv_secret-2");
    expect(sheet(renderer)).toMatchObject({ service: SERVICE, target: { token: "inv_secret-2" } });
    await act(async () => answerFirst(usable));
    expect(mocks.alert).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("asks before a link that opened the app switches to its server", async () => {
    const { renderer } = renderShell({
      destination: {
        kind: "workspace_join",
        token: "inv_secret-1",
        source: "invitation",
        service: other,
      },
      fromLink: true,
    });
    await act(async () => undefined);
    expect(sheet(renderer)?.target).toBeUndefined();
    expect(mocks.saveService).not.toHaveBeenCalled();
    await press("Switch server");
    expect(mocks.saveService).toHaveBeenCalledExactlyOnceWith(other);
    expect(sheet(renderer)).toMatchObject({ service: other, target: { token: "inv_secret-1" } });
    act(() => renderer.unmount());
  });

  it("opens an invitation on the current server without asking", async () => {
    const { renderer } = renderShell();
    await receive(`sigo://join/inv_secret-1?service=${SERVICE.origin}`);
    expect(sheet(renderer)).toMatchObject({ service: SERVICE, target: { token: "inv_secret-1" } });
    expect(mocks.probeService).not.toHaveBeenCalled();
    expect(mocks.alert).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

/** The name that the bar of the open terminal shows. */
function openTitle(renderer: ReturnType<typeof renderShell>["renderer"]) {
  const header = terminalObserver(renderer)?.props.pageHeader as PageHeader;
  return titleIn(header.leadingView)?.title;
}

describe("MobileScreen navigation stack (SIGO-615)", () => {
  it("mounts the Explainer reader from a cold link while the Account home is offline", async () => {
    mocks.signedIn = false;
    const target = { workspaceId: "workspace", id: crypto.randomUUID() };
    const { renderer } = renderShell({
      destination: { kind: "explainer", target },
      fromLink: true,
    });
    try {
      await act(async () => {
        await import("./explainers/explainer-screen.tsx");
      });
      const reader = renderer.container.queryAll((el) => el.type === "MockExplainerScreen")[0];
      expect(reader?.props).toMatchObject({ service: SERVICE, target });
    } finally {
      act(() => renderer.unmount());
    }
  });

  it("says that a sign-in to a connector was lost when its answer opened Sigo", () => {
    const { renderer } = renderShell({
      destination: { kind: "lost_connector_sign_in" },
      fromLink: true,
    });
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(
      "The sign-in was not finished",
      expect.stringContaining("Reconnect"),
    );
    act(() => renderer.unmount());
  });

  it("keeps the invitation open when signing out to use another account fails", async () => {
    // Signed in, the shell reopens a remembered invitation at once and would hide a sheet that closed too early.
    mocks.signedIn = false;
    const { renderer } = renderShell({
      destination: { kind: "workspace_join", token: "inv_secret-1", source: "invitation" },
      fromLink: true,
    });
    const sheet = () => renderer.container.queryAll((el) => el.type === "WorkspaceJoinSheet")[0];
    act(() =>
      (accountHome(renderer).props.onViewerChange as (info: unknown) => void)({
        signOut: async () => {
          throw new Error("Network request failed");
        },
      }),
    );
    await act(async () => {
      await expect((sheet()?.props.onUseAnotherAccount as () => Promise<void>)()).rejects.toThrow(
        "Network request failed",
      );
    });
    expect(sheet()?.props.target).toMatchObject({ token: "inv_secret-1" });
    act(() => renderer.unmount());
  });

  it("never renders Back to terminal header on Home and unmounts TerminalScreen on pop while keeping drafts", () => {
    const { renderer } = renderShell();
    expect(accountHome(renderer).props.tab).toBe("inbox");
    expect(terminalObserver(renderer)).toBeUndefined();

    // Open a terminal from the Search tab and save a draft in memory.
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("search"));
    const ref = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };
    const link = terminalLink(SERVICE, ref);
    const target = terminalDraftTargetFromLink(link);
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(ref, "zsh"),
    );

    expect(mocks.observerMounts).toBe(1);
    expect(mocks.observerUnmounts).toBe(0);
    // Terminal uses the system back button, titled by the root item ("Search").
    expect(screenStackItems(renderer)[0]?.props.headerConfig).toMatchObject({ title: "Search" });
    terminalDrafts.set(target, "terminal", "git status");

    // Pop back: TerminalScreen unmounts completely, Home returns to Search without any Back to terminal bar.
    nativeBack(renderer);
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(mocks.observerUnmounts).toBe(1);
    expect(accountHome(renderer).props.tab).toBe("search");
    expect(findAllText(renderer).join(" ")).not.toContain("Back to terminal");
    expect(terminalDrafts.get(target, "terminal")).toBe("git status");

    // Android hardware back on root tab returns false to let OS exit.
    expect(dispatchBack(mocks.backHandlers)).toBe(false);

    // Reopening the terminal mounts a fresh view while the draft remains intact.
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(ref, "zsh"),
    );
    expect(mocks.observerMounts).toBe(2);
    expect(terminalDrafts.get(target, "terminal")).toBe("git status");
    act(() => renderer.unmount());
  });

  it("clears the draft of a pane the fresh directory no longer lists and keeps the open pane's draft (SIGO-716)", () => {
    const { renderer } = renderShell();
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("search"));
    const open = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };
    const closed = { environmentId: "env-1", coreId: "core-1", terminalId: "t2" };
    const openTarget = terminalDraftTargetFromLink(terminalLink(SERVICE, open));
    const closedTarget = terminalDraftTargetFromLink(terminalLink(SERVICE, closed));
    terminalDrafts.set(openTarget, "terminal", "keep me");
    terminalDrafts.set(closedTarget, "terminal", "pane is gone");
    mocks.projectionAddresses = ["t1"];
    try {
      act(() =>
        (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(open, "zsh"),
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
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)({
        environmentId: "env-1",
        botId: "bot-1",
      }),
    );
    expect(botChat(renderer)?.props.active).toBe(true);
    expect(mocks.botMounts).toBe(1);

    // Push terminal from inside BotChatScreen: BotChatScreen stays mounted underneath while Terminal is on top.
    const ref = { environmentId: "env-1", coreId: "core-1", terminalId: "t-bot" };
    act(() =>
      (botChat(renderer)?.props.onOpenTerminal as (...args: unknown[]) => void)(ref, "Agent"),
    );
    expect(botChat(renderer)?.props.active).toBe(false);
    expect(mocks.observerMounts).toBe(1);

    // Hardware back pops Terminal -> unmounts Terminal and reactivates BotChatScreen without remounting it.
    expect(dispatchBack(mocks.backHandlers)).toBe(true);
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(mocks.observerUnmounts).toBe(1);
    expect(botChat(renderer)?.props.active).toBe(true);
    expect(mocks.botMounts).toBe(1);
    expect(mocks.botUnmounts).toBe(0);

    // Second hardware back pops BotChatScreen -> unmounts Bot and returns to Bots tab.
    expect(dispatchBack(mocks.backHandlers)).toBe(true);
    expect(botChat(renderer)).toBeUndefined();
    expect(mocks.botUnmounts).toBe(1);
    expect(accountHome(renderer).props.tab).toBe("bots");
    expect(findAllText(renderer).join(" ")).not.toContain("Back to terminal");
    act(() => renderer.unmount());
  });

  it("goes to Terminals from Chat after an answer, and from a terminal that is gone", () => {
    mocks.projectionChatAvailable = true;
    const { renderer } = renderShell();
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    act(() =>
      (accountHome(renderer).props.onOpenBot as (...args: unknown[]) => void)({
        environmentId: "env-1",
        botId: "bot-1",
      }),
    );
    act(() =>
      (botChat(renderer)?.props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", terminalId: "t-chat" },
        "Claude",
      ),
    );
    expect(terminalChat(renderer)).toBeDefined();

    // `Back to Terminals` clears the entire stack and shows the first tab.
    act(() => (terminalChat(renderer)?.props.onHome as () => void)());
    expect(terminalChat(renderer)).toBeUndefined();
    expect(botChat(renderer)).toBeUndefined();
    expect(accountHome(renderer).props.tab).toBe("inbox");

    // So does the one of a terminal that is gone.
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("bots"));
    mocks.projectionChatAvailable = false;
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", terminalId: "t-err" },
        "zsh",
      ),
    );
    expect(terminalObserver(renderer)).toBeDefined();
    act(() => (terminalObserver(renderer)?.props.onSpaces as () => void)());
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(accountHome(renderer).props.tab).toBe("inbox");
    act(() => renderer.unmount());
  });

  it("opens a terminal on the view it had last, also before the computer answers", () => {
    const reference = { environmentId: "env-1", coreId: "core-1", terminalId: "t-view" };
    const { renderer } = renderShell();
    const open = () =>
      act(() =>
        (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
          reference,
          "Claude",
        ),
      );
    const back = () => act(() => (terminalChat(renderer)?.props.onHome as () => void)());
    mocks.projectionChatAvailable = true;

    chooseTerminalView(reference, "chat");
    mocks.projectionLoading = true;
    open();
    expect(terminalChat(renderer)).toBeDefined();
    back();

    // `Open chat` on a request shows Chat once and leaves the choice alone.
    chooseTerminalView(reference, "terminal");
    visitChat(reference);
    mocks.projectionLoading = false;
    open();
    expect(terminalChat(renderer)).toBeDefined();
    back();
    open();
    expect(terminalChat(renderer)).toBeUndefined();
    expect(terminalObserver(renderer)).toBeDefined();

    // While the computer is not read, a line that waits stays: unknown is not "no shell".
    mocks.projectionLoading = true;
    open();
    expect(terminalObserver(renderer)?.props.shell).toBeUndefined();
    act(() => renderer.unmount());
  });

  it("resets the detail stack on foreground terminal deep link or bot push without piling stale terminals", async () => {
    const { renderer } = renderShell();
    act(() => (accountHome(renderer).props.onTab as (tab: string) => void)("search"));
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        { environmentId: "env-1", coreId: "core-1", terminalId: "t-old" },
        "Old",
      ),
    );
    expect(openTitle(renderer)).toBe("Old");

    // Foreground deep link replaces stack and sets root tab to Inbox.
    const id = "3f1c9a2e-6b7d-4e5f-8a9b-0c1d2e3f4a5b";
    const incoming = terminalLink(SERVICE, {
      environmentId: id,
      coreId: "core-2",
      terminalId: "t-new",
    });
    act(() => {
      for (const listener of mocks.urlListeners) listener({ url: incoming.href });
    });
    expect(openTitle(renderer)).toBe("t-new");
    expect(screenStackItems(renderer)[0]?.props.headerConfig).toMatchObject({ title: "Terminals" });

    // The verified notification requests a channel before changing the navigation.
    vi.mocked(mocks.notificationPrewarm).mockImplementationOnce((service, environmentId) => {
      expect(service.origin).toBe(SERVICE.origin);
      expect(environmentId).toBe("env-3");
      expect(terminalObserver(renderer)).toBeDefined();
      expect(botChat(renderer)).toBeUndefined();
    });
    await act(async () =>
      mocks.pushHandler?.({
        service: SERVICE,
        bot: { environmentId: "env-3", botId: "bot-9", botName: "Helper" },
      }),
    );
    expect(mocks.notificationPrewarm).toHaveBeenCalledWith(SERVICE, "env-3");
    expect(terminalObserver(renderer)).toBeUndefined();
    expect(botChat(renderer)?.props.botId).toBe("bot-9");
    expect(dispatchBack(mocks.backHandlers)).toBe(true);
    expect(botChat(renderer)).toBeUndefined();
    expect(accountHome(renderer).props.tab).toBe("bots");
    act(() => renderer.unmount());
  });

  it("opens a notification of another account only once that account is in use", async () => {
    const { renderer } = renderShell();
    const work = { id: "work", name: "acme-zio" };
    const push = {
      service: SERVICE,
      bot: { environmentId: "env-3", botId: "bot-9", botName: "Helper" },
    };
    mocks.owner.mockResolvedValue(work);
    mocks.switchTo.mockRejectedValueOnce(new Error("The session of this account has ended."));
    await act(async () => mocks.pushHandler?.(push));
    expect(mocks.alert).toHaveBeenLastCalledWith(
      "Could not switch to acme-zio",
      "Choose the account in Settings.",
    );
    expect(botChat(renderer)).toBeUndefined();

    mocks.switchTo.mockImplementationOnce(async () => expect(botChat(renderer)).toBeUndefined());
    await act(async () => mocks.pushHandler?.(push));
    expect(mocks.owner).toHaveBeenCalledWith(SERVICE, "env-3");
    expect(mocks.switchTo).toHaveBeenLastCalledWith({ service: SERVICE, next: work });
    expect(botChat(renderer)?.props.botId).toBe("bot-9");
    mocks.owner.mockResolvedValue(undefined);
    act(() => renderer.unmount());
  });

  it("preserves active terminal, draft, and bot selection across narrow <-> iPad split breakpoint changes", () => {
    const { renderer, rerender } = renderShell();
    const ref = { environmentId: "env-1", coreId: "core-1", terminalId: "t-split" };
    const link = terminalLink(SERVICE, ref);
    const target = terminalDraftTargetFromLink(link);
    act(() =>
      (accountHome(renderer).props.onOpenTerminal as (...args: unknown[]) => void)(
        ref,
        "Split Term",
      ),
    );
    terminalDrafts.set(target, "terminal", "keep across resize");
    expect(screenStacks(renderer)).toHaveLength(1);
    expect(terminalObserver(renderer)?.props.tablet).toBe(false);

    // Resize to iPad split: the root modal host ScreenStack wraps the list and a stack of what is open beside it,
    // keeping terminal + draft + selection.
    mocks.splitLayout = { split: true, sidebarWidth: 340 };
    rerender();
    expect(screenStacks(renderer)).toHaveLength(2);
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
    expect(openTitle(renderer)).toBe("Split Term");
    expect(terminalDrafts.get(target, "terminal")).toBe("keep across resize");
    expect(findAllText(renderer).join(" ")).not.toContain("Back to terminal");
    act(() => renderer.unmount());
  });
});
