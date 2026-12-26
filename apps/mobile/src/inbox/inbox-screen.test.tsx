import { AccountInboxStore } from "@sigo/environment/client";
import type { TerminalInbox } from "@sigo/terminals/contract";
import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { shareMock, setStringAsyncMock } = vi.hoisted(() => ({
  shareMock: vi.fn(),
  setStringAsyncMock: vi.fn(),
}));

vi.mock("./inbox-local-tasks.tsx", () => ({ InboxLocalTasks: "InboxLocalTasks" }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Share: {
    share: shareMock,
    sharedAction: "sharedAction",
    dismissedAction: "dismissedAction",
  },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
}));

vi.mock("expo-clipboard", () => ({
  setStringAsync: setStringAsyncMock,
}));

// InboxScreen hosts its native bar in PageStack (SIGO-658), which reads safe-area insets.
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    accent: "#4F57D9",
    fg: "#000000",
    fgOnAccent: "#FFFFFF",
    fgSubtle: "#666666",
    fillRegular: "#E5E5EA",
  }),
}));

vi.mock("../environment-api.ts", () => ({
  markInboxEntry: vi.fn(),
}));

vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: vi.fn(),
}));

vi.mock("../push-notifications.ts", () => ({
  registerPushAll: vi.fn(),
}));

vi.mock("./use-inbox-verification.ts", () => ({
  useVerification: () => ({
    verifying: false,
    notice: undefined,
    verify: vi.fn(),
    cancel: vi.fn(),
  }),
}));

vi.mock("./inbox-bot-rows.tsx", () => ({
  BotInboxSections: "BotInboxSections",
}));

vi.mock("./inbox-handoff.tsx", () => ({
  HandoffCard: "HandoffCard",
}));

vi.mock("./inbox-sections.tsx", () => ({
  InboxSections: "InboxSections",
}));

vi.mock("./computer-unreachable.tsx", () => ({
  ComputerUnreachable: "ComputerUnreachable",
}));

vi.mock("./entry-menu.tsx", () => ({ EntryMenu: () => null }));
vi.mock("./quick-reply.tsx", () => ({
  QuickReply: "QuickReply",
}));

vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  const { useCopy } = await import("../ui/infra/use-copy/useCopy.ts");
  return {
    useSheetWith: () => ({ controller: {}, subject: null, present: vi.fn() }),
    Button: "Button",
    Callout: "Callout",
    EmptyState: "EmptyState",
    Icon: "Icon",
    IconHero: "IconHero",
    Inset: "Inset",
    SectionTitle: "SectionTitle",
    SettingsGroup: "SettingsGroup",
    SettingsRow: (props: Record<string, unknown>) =>
      createElement(
        "SettingsRow",
        props,
        props.leading as never,
        props.sub as never,
        props.control as never,
      ),
    SkeletonList: "SkeletonList",
    Spinner: "Spinner",
    useCopy,
    useHomeTabBottomInset: () => 0,
  };
});

import type { ComputerInbox } from "./account-inbox-feed.ts";
import { InboxScreen } from "./inbox-screen.tsx";

const EXPECTED_DOWNLOAD_URL = "https://github.com/sigoai/sigo/releases/latest";

function makeFeed() {
  return new AccountInboxStore<TerminalInbox>(
    () => ({
      async *[Symbol.asyncIterator]() {
        // No live stream events needed for static InboxScreen state tests.
      },
    }),
    () => undefined,
  );
}

function render(node: ReactElement) {
  const renderer = createRoot({
    textComponentTypes: ["Text", "Button", "Callout", "IconHero", "SectionTitle", "SettingsRow"],
  });
  act(() => renderer.render(node));
  return renderer;
}

describe("InboxScreen zero-computer guide", () => {
  beforeEach(() => {
    shareMock.mockReset();
    setStringAsyncMock.mockReset();
    shareMock.mockResolvedValue({ action: "sharedAction" });
    setStringAsyncMock.mockResolvedValue(true);
  });

  it("does not flash NoComputerGuide while computers are still loading", () => {
    const renderer = render(
      <InboxScreen
        service={new URL("https://api.sigo.sh")}
        inboxes={[]}
        feed={makeFeed()}
        live
        computersState={{
          loaded: false,
          failed: false,
          onRetry: vi.fn(),
          accountName: "alex-chen",
          onConfirmDevice: vi.fn(),
        }}
        onRetry={vi.fn()}
        openTerminal={vi.fn()}
        showInSpaces={vi.fn()}
        onSettings={vi.fn()}
      />,
    );

    expect(
      renderer.container.queryAll((element) => element.props.testID === "no-computer"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll((element) => element.props.testID === "inbox-none"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll((element) => element.props.testID === "inbox-computers-failed"),
    ).toHaveLength(0);
    const skeletons = renderer.container.queryAll((element) => element.type === "SkeletonList");
    expect(skeletons).toHaveLength(1);
    expect(skeletons[0]?.props.accessibilityLabel).toBe("Loading Inbox");

    act(() => renderer.unmount());
  });

  it("shows a retryable error callout instead of spinning on SkeletonList when computers fail to load", () => {
    const onRetryComputers = vi.fn();
    const renderer = render(
      <InboxScreen
        service={new URL("https://api.sigo.sh")}
        inboxes={[]}
        feed={makeFeed()}
        live
        computersState={{
          loaded: false,
          failed: true,
          onRetry: onRetryComputers,
          accountName: "alex-chen",
          onConfirmDevice: vi.fn(),
        }}
        onRetry={vi.fn()}
        openTerminal={vi.fn()}
        showInSpaces={vi.fn()}
        onSettings={vi.fn()}
      />,
    );

    expect(renderer.container.queryAll((element) => element.type === "SkeletonList")).toHaveLength(
      0,
    );
    expect(
      renderer.container.queryAll((element) => element.props.testID === "no-computer"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll((element) => element.props.testID === "inbox-none"),
    ).toHaveLength(0);

    const callout = renderer.container.queryAll(
      (element) => element.props.testID === "inbox-computers-failed",
    )[0];
    expect(callout).toBeDefined();
    expect(callout?.props.tone).toBe("destructive");
    const action = callout?.props.action as { label: string; onPress: () => void } | undefined;
    expect(action?.label).toBe("Retry");
    act(() => {
      action?.onPress();
    });
    expect(onRetryComputers).toHaveBeenCalledTimes(1);

    act(() => renderer.unmount());
  });

  it("renders interactive NoComputerGuide on 0 loaded computers for official and self-hosted services", async () => {
    for (const origin of ["https://api.sigo.sh", "https://sigo.self-hosted.example"]) {
      shareMock.mockClear();
      const onConfirmDevice = vi.fn();
      const renderer = render(
        <InboxScreen
          service={new URL(origin)}
          inboxes={[]}
          feed={makeFeed()}
          live
          computersState={{
            loaded: true,
            failed: false,
            onRetry: vi.fn(),
            accountName: "alex-chen",
            onConfirmDevice,
          }}
          onRetry={vi.fn()}
          openTerminal={vi.fn()}
          showInSpaces={vi.fn()}
          onSettings={vi.fn()}
        />,
      );

      expect(
        renderer.container.queryAll((element) => element.props.testID === "no-computer"),
      ).toHaveLength(1);
      expect(
        renderer.container.queryAll((element) => element.props.testID === "inbox-none"),
      ).toHaveLength(0);

      const scroll = renderer.container.queryAll(
        (element) => element.props.testID === "inbox-screen",
      )[0];
      expect(scroll?.props.className).toBe("bg-surface-grouped");

      const rows = renderer.container.queryAll((element) => element.type === "SettingsRow");
      expect(rows.map((row) => row.props.label)).toEqual([
        "Send the download link to your computer",
        "Server has no GUI",
        "Enter device code from computer",
      ]);

      const shareRow = renderer.container.queryAll(
        (element) => element.props.testID === "share-download-link",
      )[0];
      await act(async () => {
        await (shareRow?.props.onPress as () => Promise<void>)();
      });
      expect(shareMock).toHaveBeenCalledWith({
        url: EXPECTED_DOWNLOAD_URL,
        message: "Download Sigo Desktop",
      });

      const deviceCodeRow = renderer.container.queryAll(
        (element) => element.props.testID === "confirm-device-code",
      )[0];
      act(() => {
        (deviceCodeRow?.props.onPress as () => void)();
      });
      expect(onConfirmDevice).toHaveBeenCalledTimes(1);

      act(() => renderer.unmount());
    }
  });

  it("renders Inbox is clear rather than NoComputerGuide when computers exist with zero entries", () => {
    const emptyComputerInbox: ComputerInbox = {
      computer: {
        id: "env-1",
        name: "MacBook Pro",
        online: true,
        lastSeenAt: new Date(1_700_000_000_000),
      },
      inbox: {
        entries: [],
        fallback: null,
      },
      connected: true,
      failure: undefined,
      refused: undefined,
    };
    const renderer = render(
      <InboxScreen
        service={new URL("https://api.sigo.sh")}
        inboxes={[emptyComputerInbox]}
        feed={makeFeed()}
        live
        computersState={{
          loaded: true,
          failed: false,
          onRetry: vi.fn(),
          accountName: "alex-chen",
          onConfirmDevice: vi.fn(),
        }}
        onRetry={vi.fn()}
        openTerminal={vi.fn()}
        showInSpaces={vi.fn()}
        onSettings={vi.fn()}
      />,
    );

    expect(
      renderer.container.queryAll((element) => element.props.testID === "no-computer"),
    ).toHaveLength(0);
    const empty = renderer.container.queryAll((element) => element.props.testID === "inbox-none");
    expect(empty).toHaveLength(1);
    expect(empty[0]?.props.title).toBe("Inbox is clear");

    act(() => renderer.unmount());
  });
});
