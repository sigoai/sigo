// Spaces native pinned navigation bar (SIGO-660, design decision 0126): the Spaces tab declares a large-title bar
// with a Settings gear and the system navigation bar search field instead of in-content headers; typing filters
// terminals and computers in place, and cancelling restores the Spaces list.
import type { TerminalReference } from "@sigo/terminals/contract";
import { act, type ReactElement } from "react";
import type { ScreenStackHeaderConfigProps } from "react-native-screens";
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

vi.mock("../ui/index.ts", () => ({
  EmptyState: "EmptyState",
  FormScrollView: "FormScrollView",
  Icon: "Icon",
  IconButton: "IconButton",
  SettingsGroup: "SettingsGroup",
  SettingsRow: "SettingsRow",
}));

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { barItem, headerSubviews, stackItemHeader } from "../page-header/testing.ts";
import { PlatformContext, type MobilePlatform } from "../platform/theme/themeState.ts";
import { SpacesPage } from "./spaces-page.tsx";
import { SpacesScrollView } from "./spaces-scroll.tsx";

const BUILD: TerminalReference = { environmentId: "mac", coreId: "core-1", terminalId: "%1" };

function computer(id: string, name: string, online: boolean, titles: string[]): ComputerInbox {
  return {
    computer: { id, name, online },
    connected: online,
    refused: undefined,
    inbox: {
      entries: [],
      fallback: titles.map((title, index) => ({
        reference: { environmentId: id, coreId: "core-1", terminalId: `%${index + 1}` },
        title,
      })),
    },
  };
}

const INBOXES = [
  computer("mac", "MacBook", true, ["build watcher", "claude"]),
  computer("vps", "vps-tokyo", false, ["deploy"]),
];

/** Stand-in for a Spaces screen: every Spaces screen scrolls in `SpacesScrollView`. */
function SpacesList() {
  return <SpacesScrollView testID="spaces-list" />;
}

function page(
  extra: Partial<{
    onSettings: () => void;
    onOpenTerminal: (reference: TerminalReference, title: string) => void;
    onOpenComputer: (computer: { id: string; name: string }) => void;
    back: { title: string; onPress: () => void };
  }> = {},
): ReactElement {
  return (
    <SpacesPage
      inboxes={INBOXES}
      onSettings={extra.onSettings ?? vi.fn()}
      onOpenTerminal={extra.onOpenTerminal ?? vi.fn()}
      onOpenComputer={extra.onOpenComputer ?? vi.fn()}
      {...(extra.back !== undefined && { back: extra.back })}
    >
      <SpacesList />
    </SpacesPage>
  );
}

function render(node: ReactElement, platform: MobilePlatform = "ios") {
  const renderer = createRoot({ textComponentTypes: ["Text", "SettingsRow"] });
  act(() => renderer.render(<PlatformContext value={platform}>{node}</PlatformContext>));
  return renderer;
}

function searchBar(header: ScreenStackHeaderConfigProps) {
  const view = headerSubviews(header, "ScreenStackHeaderSearchBarView")[0];
  const bar = (view?.props as { children?: ReactElement<Record<string, unknown>> } | undefined)
    ?.children;
  if (!bar) throw new Error("Search bar not declared");
  return bar.props;
}

function type(renderer: ReturnType<typeof render>, text: string) {
  const bar = searchBar(stackItemHeader(renderer.container));
  act(() => (bar.onChangeText as (event: unknown) => void)({ nativeEvent: { text } }));
}

function byTestID(renderer: ReturnType<typeof render>, testID: string) {
  return renderer.container.queryAll((node) => node.props.testID === testID);
}

function visible(renderer: ReturnType<typeof render>, testID: string) {
  const node = byTestID(renderer, testID)[0];
  if (!node) return false;
  for (let current = node.parent; current; current = current.parent)
    if ((current.props.style as { display?: string } | undefined)?.display === "none") return false;
  return true;
}

describe("Spaces native pinned navigation bar (iOS)", () => {
  it("declares a large-title Spaces bar with a Settings gear and the system search field", () => {
    const onSettings = vi.fn();
    const renderer = render(page({ onSettings }));
    const header = stackItemHeader(renderer.container);

    expect(header.hidden).toBe(false);
    expect(header.title).toBe("Spaces");
    expect(header.largeTitle).toBe(true);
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
    expect(header.headerLeftBarButtonItems ?? []).toEqual([]);

    // The search field lives in the bar and collapses with the large title; no in-content search field.
    expect(searchBar(header)).toMatchObject({ placeholder: "Search", hideWhenScrolling: true });
    expect(byTestID(renderer, "sidebar-search")).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("scrolls the Spaces list under the bar with system content insets", () => {
    const renderer = render(page());
    expect(byTestID(renderer, "spaces-list")[0]?.props.contentInsetAdjustmentBehavior).toBe(
      "automatic",
    );
    act(() => renderer.unmount());
  });

  it("filters terminals and computers as the user types and restores the list on cancel", () => {
    const renderer = render(page());
    expect(visible(renderer, "spaces-list")).toBe(true);
    expect(byTestID(renderer, "sidebar-search-results")).toHaveLength(0);

    type(renderer, "build");
    expect(visible(renderer, "spaces-list")).toBe(false);
    const results = byTestID(renderer, "sidebar-search-results")[0];
    expect(results?.props.contentInsetAdjustmentBehavior).toBe("automatic");
    expect(byTestID(renderer, "sidebar-search-terminal-mac-%1")).toHaveLength(1);
    expect(byTestID(renderer, "sidebar-search-terminal-mac-%2")).toHaveLength(0);

    type(renderer, "tokyo");
    expect(byTestID(renderer, "sidebar-search-computer-vps")).toHaveLength(1);
    expect(byTestID(renderer, "sidebar-search-terminal-vps-%1")).toHaveLength(1);

    act(() => (searchBar(stackItemHeader(renderer.container)).onCancelButtonPress as () => void)());
    expect(byTestID(renderer, "sidebar-search-results")).toHaveLength(0);
    expect(visible(renderer, "spaces-list")).toBe(true);
    act(() => renderer.unmount());
  });

  it("opens a matched terminal or computer and clears the search", () => {
    const onOpenTerminal = vi.fn();
    const onOpenComputer = vi.fn();
    const renderer = render(page({ onOpenTerminal, onOpenComputer }));

    type(renderer, "build");
    act(() =>
      (byTestID(renderer, "sidebar-search-terminal-mac-%1")[0]?.props.onPress as () => void)(),
    );
    expect(onOpenTerminal).toHaveBeenCalledWith(BUILD, "build watcher", { computer: "MacBook" });
    expect(byTestID(renderer, "sidebar-search-results")).toHaveLength(0);

    type(renderer, "mac");
    act(() =>
      (byTestID(renderer, "sidebar-search-computer-mac")[0]?.props.onPress as () => void)(),
    );
    expect(onOpenComputer).toHaveBeenCalledWith({ id: "mac", name: "MacBook" });
    expect(byTestID(renderer, "sidebar-search-results")).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("puts the in-tab back to My computers in the bar instead of in content", () => {
    const onPress = vi.fn();
    const renderer = render(page({ back: { title: "My computers", onPress } }));
    const back = barItem(stackItemHeader(renderer.container), "Back to My computers");
    expect(back).toMatchObject({ type: "button", title: "My computers" });
    act(() => (back?.type === "button" ? back.onPress() : undefined));
    expect(onPress).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });
});

describe("Spaces native pinned navigation bar (Android)", () => {
  it("keeps search in the top app bar, clears it when search closes, and elevates the bar once scrolled", () => {
    const renderer = render(page(), "android");
    expect(stackItemHeader(renderer.container).hideShadow).toBe(true);

    type(renderer, "build");
    expect(byTestID(renderer, "sidebar-search-results")).toHaveLength(1);
    act(() => (searchBar(stackItemHeader(renderer.container)).onClose as () => void)());
    expect(byTestID(renderer, "sidebar-search-results")).toHaveLength(0);

    const list = byTestID(renderer, "spaces-list")[0];
    act(() =>
      (list?.props.onScroll as (event: unknown) => void)({
        nativeEvent: { contentOffset: { x: 0, y: 40 } },
      }),
    );
    expect(stackItemHeader(renderer.container).hideShadow).toBe(false);
    act(() => renderer.unmount());
  });
});
