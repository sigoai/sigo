// Stack hosts map a page's `PageHeader` to the native header config react-native-screens receives (SIGO-658).
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ OS: "ios", Version: "26.0" }));

vi.mock("react-native", () => ({
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Platform: platform,
  Pressable: "Pressable",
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

import { MobileScreenStack } from "../mobile-stack.tsx";
import { PlatformContext, type MobilePlatform } from "../platform/theme/themeState.ts";
import type { PageHeader } from "./page-header.ts";
import { PageStack } from "./page-stack.tsx";
import { barItem, headerSubviews, menuRows, stackItemHeader } from "./testing.ts";

function render(node: ReactElement, os: MobilePlatform = "ios") {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(<PlatformContext value={os}>{node}</PlatformContext>));
  return renderer;
}

function page(header: PageHeader | undefined, os: MobilePlatform = "ios") {
  return render(<PageStack header={header}>{createElement("Content")}</PageStack>, os);
}

beforeEach(() => {
  platform.Version = "26.0";
});

describe("PageStack native header mapping", () => {
  it("keeps the bar hidden and pads the status bar for pages without a header", () => {
    const renderer = page(undefined);
    expect(stackItemHeader(renderer.container)).toEqual({ hidden: true });
    const content = renderer.container.queryAll((node) => node.type === "Content")[0];
    expect(content?.parent?.props.style).toEqual([{ flex: 1 }, { paddingTop: 47 }]);
    act(() => renderer.unmount());
  });

  it("uses the system opaque bar below iOS 26 and lays content below the bar when asked", () => {
    platform.Version = "18.4";
    const large = page({ title: "Inbox", titleMode: "large" });
    expect(stackItemHeader(large.container)).toMatchObject({ largeTitle: true, translucent: true });
    expect(stackItemHeader(large.container).backgroundColor).toBeUndefined();
    act(() => large.unmount());

    platform.Version = "26.0";
    const below = page({ title: "Terminal", contentBehindBar: false });
    expect(stackItemHeader(below.container)).toMatchObject({
      largeTitle: false,
      translucent: false,
    });
    expect(stackItemHeader(below.container).backgroundColor).toBeUndefined();
    act(() => below.unmount());
  });

  it("maps buttons, command menus, back title, title view, and search for iOS", () => {
    const done = vi.fn();
    const rename = vi.fn();
    const renderer = page({
      title: "Settings",
      backTitle: "Inbox",
      right: [
        {
          kind: "button",
          title: "Done",
          variant: "done",
          accessibilityLabel: "Done",
          onPress: done,
        },
        {
          kind: "menu",
          icon: "ellipsis-horizontal",
          accessibilityLabel: "More",
          actions: [{ title: "Rename", onPress: rename }],
        },
      ],
      titleView: createElement("TitleWithSubtitle"),
      search: { placeholder: "Search", onChangeText: vi.fn() },
    });
    const header = stackItemHeader(renderer.container);
    expect(header).toMatchObject({ title: "Settings", backTitle: "Inbox", color: "#000000" });
    expect(barItem(header, "Done")).toMatchObject({
      type: "button",
      title: "Done",
      variant: "done",
    });
    const more = barItem(header, "More");
    expect(more).toMatchObject({ icon: { type: "sfSymbol", name: "ellipsis" } });
    // Command menus carry no checkmark state and no single-selection grouping.
    expect(menuRows(more)).toEqual([{ title: "Rename", checked: undefined }]);
    expect(more?.type === "menu" && more.menu.singleSelection).toBeFalsy();
    expect(headerSubviews(header, "ScreenStackHeaderCenterView")).toHaveLength(1);
    const search = headerSubviews(header, "ScreenStackHeaderSearchBarView")[0];
    expect((search?.props as { children: ReactElement }).children.props).toMatchObject({
      placeholder: "Search",
      placement: "stacked",
      hideWhenScrolling: true,
      allowToolbarIntegration: false,
    });
    act(() => renderer.unmount());
  });

  it("renders Android items as JS buttons inside the top app bar instead of native iOS bar items", () => {
    const renderer = page(
      {
        title: "Inbox",
        right: [
          {
            kind: "button",
            icon: "settings-outline",
            accessibilityLabel: "Settings",
            onPress: vi.fn(),
          },
        ],
      },
      "android",
    );
    const header = stackItemHeader(renderer.container);
    expect(header.headerRightBarButtonItems).toBeUndefined();
    expect(header).toMatchObject({ translucent: false, titleColor: "#000000", hideShadow: true });
    const right = headerSubviews(header, "ScreenStackHeaderRightView")[0];
    const items = render(right as ReactElement, "android");
    expect(
      items.container.queryAll((node) => node.props.accessibilityLabel === "Settings"),
    ).not.toHaveLength(0);
    act(() => items.unmount());
    act(() => renderer.unmount());
  });
});

describe("MobileScreenStack detail headers", () => {
  it("shows a native bar for detail entries with a header and drops their manual top inset", () => {
    const renderer = render(
      <MobileScreenStack
        root={createElement("Home")}
        rootTitle="Bots"
        rootSafeArea={false}
        screens={[
          { key: "bot:1", content: createElement("BotChat"), header: { title: "Iris" } },
          { key: "terminal:1", content: createElement("Terminal") },
        ]}
        onDismiss={vi.fn()}
      />,
    );
    expect(stackItemHeader(renderer.container, "root")).toEqual({ hidden: true, title: "Bots" });
    expect(stackItemHeader(renderer.container, "bot:1")).toMatchObject({
      hidden: false,
      title: "Iris",
      largeTitle: false,
    });
    expect(stackItemHeader(renderer.container, "terminal:1")).toEqual({ hidden: true });

    const insetOf = (type: string) =>
      (
        renderer.container.queryAll((node) => node.type === type)[0]?.parent?.parent?.props
          .style as unknown[]
      )[2] as { paddingTop: number };
    expect(insetOf("BotChat").paddingTop).toBe(0);
    expect(insetOf("Terminal").paddingTop).toBe(47);
    expect(insetOf("Home").paddingTop).toBe(0);
    act(() => renderer.unmount());
  });
});
