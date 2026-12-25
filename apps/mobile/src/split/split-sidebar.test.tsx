// iPad sidebar column under its pinned native bar (SIGO-663, design decision 0126 §6): the jump search moves into the
// system search field of the column bar, the Inbox list stays the column's first scroll view, and the docked Spaces
// section keeps its own section header with the `My computers` back.
import { act, createElement, type ReactElement } from "react";
import type { ScreenStackHeaderConfigProps } from "react-native-screens";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: { OS: "ios", Version: "26.0" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
  Text: "Text",
  View: "View",
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 20, left: 0 }),
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fg: "#000000",
    fgMuted: "#666666",
    fgSubtle: "#888888",
    line: "#DDDDDD",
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
import { PageStack } from "../page-header/page-stack.tsx";
import { headerSubviews, stackItemHeader } from "../page-header/testing.ts";
import { PlatformContext } from "../platform/theme/themeState.ts";
import { SplitSidebar } from "./split-sidebar.tsx";

const INBOXES: ComputerInbox[] = [
  {
    computer: { id: "mac", name: "MacBook", online: true },
    connected: true,
    refused: undefined,
    inbox: {
      entries: [],
      fallback: [
        {
          reference: { environmentId: "mac", coreId: "core-1", terminalId: "%1" },
          title: "claude",
        },
      ],
    },
  },
];

function sidebar(
  extra: Partial<{
    computersOpen: boolean;
    computersBack: { title: string; onPress: () => void };
    onOpenTerminal: () => void;
  }> = {},
): ReactElement {
  return (
    <PlatformContext value="ios">
      <PageStack screenId="sidebar" header={{ title: "Inbox", titleMode: "large" }}>
        <SplitSidebar
          inboxes={INBOXES}
          inbox={createElement("ScrollView", { testID: "inbox-screen" })}
          computersNode={createElement("SpacesList")}
          computersOpen={extra.computersOpen ?? true}
          onComputersOpen={vi.fn()}
          computersBack={extra.computersBack}
          onOpenTerminal={extra.onOpenTerminal ?? vi.fn()}
          onOpenComputer={vi.fn()}
        />
      </PageStack>
    </PlatformContext>
  );
}

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text", "SettingsRow"] });
  act(() => renderer.render(node));
  return renderer;
}

function searchBar(header: ScreenStackHeaderConfigProps) {
  const view = headerSubviews(header, "ScreenStackHeaderSearchBarView")[0];
  const bar = (view?.props as { children?: ReactElement<Record<string, unknown>> } | undefined)
    ?.children;
  if (!bar) throw new Error("Search bar not declared");
  return bar.props;
}

function byTestID(renderer: ReturnType<typeof render>, testID: string) {
  return renderer.container.queryAll((node) => node.props.testID === testID);
}

function hidden(renderer: ReturnType<typeof render>, testID: string) {
  const node = byTestID(renderer, testID)[0];
  if (!node) return true;
  for (let current = node.parent; current; current = current.parent)
    if ((current.props.style as { display?: string } | undefined)?.display === "none") return true;
  return false;
}

describe("iPad sidebar column (SIGO-663)", () => {
  it("puts the jump search in the column bar instead of an in-content field", () => {
    const renderer = render(sidebar());
    const bar = searchBar(stackItemHeader(renderer.container, "sidebar"));
    expect(bar.placeholder).toBe("Jump to terminal or Space");
    expect(byTestID(renderer, "sidebar-search")).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("keeps the Inbox list as the column's first scroll view and swaps in results while searching", () => {
    const onOpenTerminal = vi.fn();
    const renderer = render(sidebar({ onOpenTerminal }));
    const firstScroll = renderer.container.queryAll(
      (node) => node.type === "ScrollView" || node.type === "FormScrollView",
    )[0];
    expect(firstScroll?.props.testID).toBe("inbox-screen");

    const bar = searchBar(stackItemHeader(renderer.container, "sidebar"));
    act(() => (bar.onChangeText as (event: unknown) => void)({ nativeEvent: { text: "clau" } }));
    expect(hidden(renderer, "sidebar-search-results")).toBe(false);
    expect(hidden(renderer, "inbox-screen")).toBe(true);

    const cancel = searchBar(stackItemHeader(renderer.container, "sidebar"));
    act(() => (cancel.onCancelButtonPress as () => void)());
    expect(byTestID(renderer, "sidebar-search-results")).toHaveLength(0);
    expect(hidden(renderer, "inbox-screen")).toBe(false);
    act(() => renderer.unmount());
  });

  it("shows the My computers back in the docked Spaces section header", () => {
    const onPress = vi.fn();
    const renderer = render(sidebar({ computersBack: { title: "My computers", onPress } }));
    const back = byTestID(renderer, "sidebar-computers-back")[0];
    expect(back?.props.accessibilityLabel).toBe("Back to My computers");
    act(() => (back?.props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());

    const root = render(sidebar());
    expect(byTestID(root, "sidebar-computers-back")).toHaveLength(0);
    act(() => root.unmount());
  });
});
