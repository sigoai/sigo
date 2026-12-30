// Stack hosts map a page's `PageHeader` to the native header config react-native-screens receives (SIGO-658).
import { act, createElement, useState, type ReactElement } from "react";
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

// The Android ChoiceSheet menu needs native sheet presence; a host keeps its props observable.
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, right: 0, bottom: 34, left: 0 }),
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fg: "#000000",
    accent: "#5B5BD6",
    fgMuted: "#666666",
    fgSubtle: "#888888",
    surfaceCanvas: "#FFFFFF",
    surfaceCard: "#F2F2F7",
  }),
}));

import { MobileScreenStack } from "../mobile-stack.tsx";
import { PlatformContext, type MobilePlatform } from "../platform/theme/themeState.ts";
import { PageHeaderDeclaration, usePageHeader, type PageHeaderPatch } from "./page-header-slot.tsx";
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

  it("keeps the bold system Done style below iOS 26, tinted with the accent", () => {
    platform.Version = "18.4";
    const renderer = page({
      title: "Settings",
      right: [
        {
          kind: "button",
          title: "Done",
          variant: "done",
          accessibilityLabel: "Done",
          onPress: vi.fn(),
        },
      ],
    });
    expect(barItem(stackItemHeader(renderer.container), "Done")).toMatchObject({
      variant: "done",
      tintColor: "#5B5BD6",
    });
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
    // One ground with the page under it, without a line between them.
    expect(stackItemHeader(below.container)).toMatchObject({
      hideShadow: true,
      backgroundColor: "#FFFFFF",
    });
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
    // iOS 26+: the board's Done is a glass capsule with an accent label, the native plain item tinted.
    expect(barItem(header, "Done")).toMatchObject({
      type: "button",
      title: "Done",
      variant: "plain",
      tintColor: "#5B5BD6",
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

describe("Android text bar items", () => {
  it("renders a text-only button as a pressable with its testID", () => {
    const skip = vi.fn();
    const renderer = page(
      {
        title: "One by one",
        right: [
          {
            kind: "button",
            title: "Skip",
            accessibilityLabel: "Skip",
            testID: "skip",
            onPress: skip,
          },
        ],
      },
      "android",
    );
    const right = headerSubviews(
      stackItemHeader(renderer.container),
      "ScreenStackHeaderRightView",
    )[0];
    const items = render(right as ReactElement, "android");
    const button = items.container.queryAll((node) => node.props.testID === "skip")[0];
    expect(button?.props.accessibilityLabel).toBe("Skip");
    act(() => (button?.props.onPress as () => void)());
    expect(skip).toHaveBeenCalledTimes(1);
    act(() => items.unmount());
    act(() => renderer.unmount());
  });
});

describe("Android menu bar items", () => {
  it("gives menus without a testID distinct anchors and no selection when nothing is checked", () => {
    const renderer = page(
      {
        title: "Terminal",
        right: [
          {
            kind: "menu",
            icon: "swap-horizontal",
            accessibilityLabel: "Switch view",
            actions: [
              { title: "Terminal", onPress: vi.fn(), checked: false },
              { title: "Chat", onPress: vi.fn(), checked: false },
            ],
          },
          {
            kind: "menu",
            icon: "ellipsis-horizontal",
            accessibilityLabel: "More options",
            actions: [
              { title: "Copy", onPress: vi.fn() },
              { title: "New tab", onPress: vi.fn(), disabled: true },
            ],
          },
        ],
      },
      "android",
    );
    const right = headerSubviews(
      stackItemHeader(renderer.container),
      "ScreenStackHeaderRightView",
    )[0];
    const items = render(right as ReactElement, "android");
    const menus = items.container.queryAll((node) => node.type === "Menu");
    expect(menus.map((node) => node.props.testID)).toEqual([
      "page-header-menu-switch-view",
      "page-header-menu-more-options",
    ]);
    expect(menus[0]?.props.value).toBeUndefined();
    // The sheet has no disabled look, so an action that cannot run now is not offered.
    expect(menus[1]?.props.options).toEqual([{ value: "0", label: "Copy" }]);
    // The menu's own touch target opens it: a pressable trigger inside would take the tap and do nothing.
    for (const menu of menus) {
      expect(menu.queryAll((node) => node.type === "Pressable")).toHaveLength(0);
      expect(menu.queryAll((node) => node.type === "View").length).toBeGreaterThan(0);
    }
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

describe("MobileScreenStack page-declared headers", () => {
  function stack(content: ReactElement, header?: PageHeader) {
    return render(
      <MobileScreenStack
        root={createElement("Home")}
        rootTitle="Inbox"
        rootSafeArea={false}
        screens={[{ key: "terminal:1", content, header }]}
        onDismiss={vi.fn()}
      />,
    );
  }

  it("lets the pushed page refine the first-frame header the shell declared", () => {
    const renderer = stack(
      <>
        <PageHeaderDeclaration
          header={{
            title: "claude",
            contentBehindBar: false,
            right: [
              {
                kind: "button",
                icon: "ellipsis-horizontal",
                accessibilityLabel: "More",
                onPress: vi.fn(),
              },
            ],
          }}
        />
        {createElement("Terminal")}
      </>,
      { title: "t1", contentBehindBar: false },
    );
    const header = stackItemHeader(renderer.container, "terminal:1");
    expect(header).toMatchObject({ hidden: false, title: "claude", translucent: false });
    expect(barItem(header, "More")).toBeDefined();
    act(() => renderer.unmount());
  });

  it("hides the bar and restores the status bar inset when the page declares a hidden header", () => {
    const renderer = stack(
      <>
        <PageHeaderDeclaration header={{ title: "t1", hidden: true }} />
        {createElement("Terminal")}
      </>,
      { title: "t1", contentBehindBar: false },
    );
    expect(stackItemHeader(renderer.container, "terminal:1")).toEqual({
      hidden: true,
      title: "t1",
    });
    const terminal = renderer.container.queryAll((node) => node.type === "Terminal")[0];
    const inset = (terminal?.parent?.parent?.props.style as unknown[])[2] as { paddingTop: number };
    expect(inset.paddingTop).toBe(47);
    act(() => renderer.unmount());
  });

  it("offsets keyboard avoidance by the bar height when content is laid out below the bar", () => {
    const renderer = stack(createElement("Terminal"), { title: "t1", contentBehindBar: false });
    const item = renderer.container.queryAll(
      (node) => node.type === "ScreenStackItem" && node.props.screenId === "terminal:1",
    )[0];
    act(() =>
      (item?.props.onHeaderHeightChange as (event: unknown) => void)({
        nativeEvent: { headerHeight: 103 },
      }),
    );
    const avoiding = renderer.container.queryAll((node) => node.type === "KeyboardAvoidingView");
    expect(avoiding.at(-1)?.props.keyboardVerticalOffset).toBe(103);
    act(() => renderer.unmount());
  });
});

describe("PageStack as a page header slot host (SIGO-663, iPad split columns)", () => {
  it("merges every page's published fields onto the column header and withdraws them on unmount", () => {
    const settings = vi.fn();
    const search = vi.fn();
    const renderer = render(
      <PageStack screenId="sidebar" header={{ title: "Inbox", titleMode: "large" }}>
        <PageHeaderDeclaration header={{ search: { placeholder: "Jump", onChangeText: search } }} />
        <PageHeaderDeclaration
          header={{
            right: [
              {
                kind: "button",
                icon: "settings-outline",
                accessibilityLabel: "Settings",
                onPress: settings,
              },
            ],
          }}
        />
        {createElement("Sidebar")}
      </PageStack>,
    );
    const header = stackItemHeader(renderer.container, "sidebar");
    expect(header).toMatchObject({ hidden: false, title: "Inbox", largeTitle: true });
    expect(barItem(header, "Settings")).toBeDefined();
    expect(headerSubviews(header, "ScreenStackHeaderSearchBarView")).toHaveLength(1);

    act(() =>
      renderer.render(
        <PlatformContext value="ios">
          <PageStack screenId="sidebar" header={{ title: "Inbox", titleMode: "large" }}>
            {createElement("Sidebar")}
          </PageStack>
        </PlatformContext>,
      ),
    );
    const withdrawn = stackItemHeader(renderer.container, "sidebar");
    expect(barItem(withdrawn, "Settings")).toBeUndefined();
    expect(headerSubviews(withdrawn, "ScreenStackHeaderSearchBarView")).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("keeps each page's merge position when it re-publishes a fresh but equal patch", () => {
    // The second page keeps one patch object across renders, as a memoized caller does.
    const spaces: PageHeaderPatch = { title: "Spaces" };
    const sidebar = (first: PageHeaderPatch) => (
      <PlatformContext value="ios">
        <PageStack screenId="sidebar" header={{ title: "Inbox", titleMode: "large" }}>
          <PageHeaderDeclaration header={first} />
          <PageHeaderDeclaration header={spaces} />
        </PageStack>
      </PlatformContext>
    );
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(sidebar({ title: "Bots" })));
    expect(stackItemHeader(renderer.container, "sidebar").title).toBe("Spaces");

    // A new object each render (the common caller shape) must not move the first page behind the second.
    act(() => renderer.render(sidebar({ title: "Bots" })));
    expect(stackItemHeader(renderer.container, "sidebar").title).toBe("Spaces");
    act(() => renderer.render(sidebar({ title: "Bots", scrolled: true })));
    expect(stackItemHeader(renderer.container, "sidebar")).toMatchObject({ title: "Spaces" });
    act(() => renderer.unmount());
  });

  it("does not re-render the host when a page re-publishes equal content", () => {
    let rerenderPage = () => {};
    function Page() {
      const [count, setCount] = useState(0);
      rerenderPage = () => setCount(count + 1);
      // A fresh object every render with unchanged field values.
      usePageHeader({ title: "claude", scrolled: false });
      return createElement("Page", { count });
    }
    const renderer = render(
      <PageStack screenId="detail" header={{ title: "t1" }}>
        <Page />
      </PageStack>,
    );
    const before = stackItemHeader(renderer.container, "detail");
    expect(before.title).toBe("claude");
    act(() => rerenderPage());
    expect(renderer.container.queryAll((node) => node.type === "Page")[0]?.props.count).toBe(1);
    expect(stackItemHeader(renderer.container, "detail")).toBe(before);
    act(() => renderer.unmount());
  });
});
