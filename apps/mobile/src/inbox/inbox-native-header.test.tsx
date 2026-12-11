// Inbox native pinned navigation bar (SIGO-658, design decision 0125): InboxScreen declares its header to the
// tab's native stack host instead of rendering an in-content header that scrolls away.
import { AccountInboxStore } from "@sigo/environment/client";
import type { TerminalInbox } from "@sigo/terminals/contract";
import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: { OS: "ios", Version: "26.0" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} },
  Text: "Text",
  View: "View",
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, right: 0, bottom: 34, left: 0 }),
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fg: "#000000",
    fgMuted: "#666666",
    fgSubtle: "#888888",
    surfaceCanvas: "#FFFFFF",
    surfaceCard: "#F2F2F7",
  }),
}));

vi.mock("../environment-api.ts", () => ({ markInboxEntry: vi.fn() }));
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: vi.fn() }));
vi.mock("../push-notifications.ts", () => ({ registerPushAll: vi.fn() }));
vi.mock("./use-inbox-verification.ts", () => ({
  useVerification: () => ({
    verifying: false,
    notice: undefined,
    verify: vi.fn(),
    cancel: vi.fn(),
  }),
}));
vi.mock("./inbox-bot-rows.tsx", () => ({ BotInboxSections: "BotInboxSections" }));
vi.mock("./inbox-handoff.tsx", () => ({ HandoffCard: "HandoffCard" }));
vi.mock("./inbox-sections.tsx", () => ({ InboxSections: "InboxSections" }));
vi.mock("./computer-unreachable.tsx", () => ({ ComputerUnreachable: "ComputerUnreachable" }));
vi.mock("./quick-reply.tsx", () => ({ QuickReply: "QuickReply" }));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  EmptyState: "EmptyState",
  FilterChips: "FilterChips",
  FilterHeader: "FilterHeader",
  Icon: "Icon",
  IconHero: "IconHero",
  Inset: "Inset",
  SectionTitle: "SectionTitle",
  SettingsGroup: "SettingsGroup",
  SettingsRow: "SettingsRow",
  SkeletonList: "SkeletonList",
  Spinner: "Spinner",
  useCopy: () => ({ copied: false, copy: vi.fn() }),
  useHomeTabBottomInset: () => 34,
}));

import {
  barItem,
  headerSubviews,
  menuRows,
  pressMenuRow,
  stackItemHeader,
} from "../page-header/testing.ts";
import { PlatformContext, type MobilePlatform } from "../platform/theme/themeState.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";
import { InboxScreen } from "./inbox-screen.tsx";

function computer(id: string, name: string, online: boolean): ComputerInbox {
  return {
    computer: { id, name, online },
    connected: online,
    refused: undefined,
    inbox: { entries: [], fallback: null },
  };
}

const TWO_COMPUTERS = [computer("mac", "MacBook", true), computer("vps", "vps-tokyo", false)];

function feed() {
  return new AccountInboxStore<TerminalInbox>(
    () => ({
      async *[Symbol.asyncIterator]() {
        // Static feed: header tests need no stream events.
      },
    }),
    () => undefined,
  );
}

function inbox(
  inboxes: readonly ComputerInbox[],
  extra: { onSettings?: () => void; sidebar?: boolean } = {},
): ReactElement {
  return (
    <InboxScreen
      service={new URL("https://api.sigo.sh")}
      inboxes={inboxes}
      feed={feed()}
      onRetry={vi.fn()}
      openTerminal={vi.fn()}
      showInSpaces={vi.fn()}
      onSettings={extra.onSettings ?? vi.fn()}
      {...(extra.sidebar === true && { sidebar: true })}
    />
  );
}

function render(node: ReactElement, platform: MobilePlatform = "ios") {
  const renderer = createRoot({
    textComponentTypes: ["Text", "Button", "Callout", "SectionTitle", "SettingsRow", "IconHero"],
  });
  act(() => renderer.render(<PlatformContext value={platform}>{node}</PlatformContext>));
  return renderer;
}

function mainScroll(renderer: ReturnType<typeof render>) {
  const scroll = renderer.container.queryAll((node) => node.props.testID === "inbox-screen")[0];
  if (!scroll) throw new Error("Inbox ScrollView not rendered");
  return scroll;
}

describe("Inbox native pinned navigation bar (iOS)", () => {
  it("declares a visible large-title Inbox bar with a Settings gear and a native computer filter menu", () => {
    const onSettings = vi.fn();
    const renderer = render(inbox(TWO_COMPUTERS, { onSettings }));
    const header = stackItemHeader(renderer.container);

    expect(header.hidden).toBe(false);
    expect(header.title).toBe("Inbox");
    expect(header.largeTitle).toBe(true);
    // iOS 26+: transparent bar, no custom background, so Liquid Glass and the scroll edge effect are system-drawn.
    expect(header.translucent).toBe(true);
    expect(header.backgroundColor).toBe("transparent");

    const settings = barItem(header, "Settings");
    expect(header.headerRightBarButtonItems).toEqual([settings]);
    expect(settings).toMatchObject({
      type: "button",
      icon: { type: "sfSymbol", name: "gearshape" },
    });
    act(() => (settings?.type === "button" ? settings.onPress() : undefined));
    expect(onSettings).toHaveBeenCalledTimes(1);

    const filter = barItem(header, "Filter by computer");
    expect(header.headerLeftBarButtonItems).toEqual([filter]);
    expect(filter).toMatchObject({ type: "menu", title: "All computers" });
    expect(menuRows(filter)).toEqual([
      { title: "All computers", checked: true },
      { title: "MacBook", checked: false },
      { title: "vps-tokyo (Offline)", checked: false },
    ]);
    act(() => renderer.unmount());
  });

  it("applies the chosen computer: the pill shows its plain name and the menu checks it", () => {
    const renderer = render(inbox(TWO_COMPUTERS));
    act(() =>
      pressMenuRow(
        barItem(stackItemHeader(renderer.container), "Filter by computer"),
        "vps-tokyo (Offline)",
      ),
    );

    const filter = barItem(stackItemHeader(renderer.container), "Filter by computer");
    expect(filter).toMatchObject({ title: "vps-tokyo" });
    expect(menuRows(filter).map((row) => row.checked)).toEqual([false, false, true]);
    act(() => renderer.unmount());
  });

  it("hides the computer filter with one computer or none", () => {
    for (const inboxes of [[computer("mac", "MacBook", true)], []]) {
      const renderer = render(inbox(inboxes));
      const header = stackItemHeader(renderer.container);
      expect(barItem(header, "Filter by computer")).toBeUndefined();
      expect(barItem(header, "Settings")).toBeDefined();
      act(() => renderer.unmount());
    }
  });

  it("scrolls content under the bar with system content insets and no in-content header", () => {
    const renderer = render(inbox(TWO_COMPUTERS));
    const scroll = mainScroll(renderer);
    expect(scroll.props.contentInsetAdjustmentBehavior).toBe("automatic");
    // System insets already include the tab bar, so only the content gap remains.
    expect(scroll.props.contentContainerStyle).toEqual({ paddingBottom: 24 });
    expect(renderer.container.queryAll((node) => node.type === "FilterHeader")).toHaveLength(0);
    expect(renderer.container.queryAll((node) => node.type === "FilterChips")).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("keeps the in-content header in the iPad sidebar, which has no native bar yet (SIGO-663)", () => {
    const renderer = render(inbox(TWO_COMPUTERS, { sidebar: true }));
    expect(renderer.container.queryAll((node) => node.type === "ScreenStackItem")).toHaveLength(0);
    expect(renderer.container.queryAll((node) => node.type === "FilterHeader")).toHaveLength(1);
    act(() => renderer.unmount());
  });
});

describe("Inbox native pinned top app bar (Android)", () => {
  it("pins an M3 top app bar with the Settings action and moves the computer chips into scrolling content", () => {
    const renderer = render(inbox(TWO_COMPUTERS), "android");
    const header = stackItemHeader(renderer.container);
    expect(header.hidden).toBe(false);
    expect(header.title).toBe("Inbox");
    expect(header.headerLeftBarButtonItems).toBeUndefined();
    expect(header.headerRightBarButtonItems).toBeUndefined();
    expect(headerSubviews(header, "ScreenStackHeaderLeftView")).toHaveLength(0);
    expect(headerSubviews(header, "ScreenStackHeaderRightView")).toHaveLength(1);

    const chips = renderer.container.queryAll((node) => node.type === "FilterChips");
    expect(chips).toHaveLength(1);
    expect(mainScroll(renderer).children[0]).toBe(chips[0]);
    const options = (chips[0]?.props.filter as { options: { label: string }[] }).options;
    expect(options.map((option) => option.label)).toEqual([
      "All computers",
      "MacBook",
      "vps-tokyo (Offline)",
    ]);
    act(() => renderer.unmount());
  });

  it("raises the top app bar to its elevated state once content scrolls under it", () => {
    const renderer = render(inbox(TWO_COMPUTERS), "android");
    expect(stackItemHeader(renderer.container)).toMatchObject({
      hideShadow: true,
      backgroundColor: "#FFFFFF",
    });

    const scroll = mainScroll(renderer);
    const onScroll = scroll.props.onScroll as (event: unknown) => void;
    act(() => onScroll({ nativeEvent: { contentOffset: { x: 0, y: 120 } } }));
    expect(stackItemHeader(renderer.container)).toMatchObject({
      hideShadow: false,
      backgroundColor: "#F2F2F7",
    });

    act(() => onScroll({ nativeEvent: { contentOffset: { x: 0, y: 0 } } }));
    expect(stackItemHeader(renderer.container).hideShadow).toBe(true);
    act(() => renderer.unmount());
  });
});
