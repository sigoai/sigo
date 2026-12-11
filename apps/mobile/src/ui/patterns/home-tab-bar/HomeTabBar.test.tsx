import { act } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HomeTabContext, type HomeTabBarProps } from "./homeTabContext.ts";
import { redirectSystemPath } from "./routes/+native-intent.ts";
import HomeTabLayout from "./routes/_layout.tsx";

const state = vi.hoisted(() => ({
  platform: { OS: "ios" },
  pathname: "/",
  router: { navigate: vi.fn() },
}));

vi.mock("react-native", () => ({ Platform: state.platform }));
vi.mock("expo-router", () => ({
  ThemeProvider: "NavigationThemeProvider",
  DarkTheme: {},
  DefaultTheme: {},
  useRouter: () => state.router,
  usePathname: () => state.pathname,
}));
vi.mock("expo-router/native-tabs", async () => {
  const { createElement } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) => createElement(name, props);
  return {
    NativeTabs: Object.assign(host("NativeTabs"), {
      Trigger: Object.assign(host("NativeTabTrigger"), {
        Icon: host("NativeTabIcon"),
        Label: host("NativeTabLabel"),
        Badge: host("NativeTabBadge"),
      }),
    }),
  };
});
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fg: "foreground", surfaceCanvas: "canvas", fillRegular: "regular" }),
}));

function props(selected: "inbox" | "bots" | "spaces" = "inbox"): HomeTabBarProps {
  return {
    items: [
      {
        key: "inbox",
        label: "Inbox",
        icon: { sf: "tray.fill", md: "inbox" },
        badge: 102,
        badgeLabel: "102 items need you",
      },
      {
        key: "bots",
        label: "Bots",
        icon: { sf: "circle.hexagongrid.fill", md: "hub" },
      },
      { key: "spaces", label: "Spaces", icon: { sf: "square.stack.fill", md: "view_agenda" } },
    ],
    selected,
    onSelect: vi.fn(),
    inbox: null,
    bots: null,
    spaces: null,
  };
}

beforeEach(() => {
  state.platform.OS = "ios";
  state.pathname = "/";
  state.router.navigate.mockClear();
});

describe("HomeTabBar native tab navigation", () => {
  it("delegates glass and selection to iOS, forwards Bots and Spaces tab presses, and caps badge at 99+", () => {
    const input = props();
    const root = createRoot();
    act(() =>
      root.render(
        <HomeTabContext value={input}>
          <HomeTabLayout />
        </HomeTabContext>,
      ),
    );
    const bar = root.container.queryAll((node) => node.type === "NativeTabs")[0];
    expect(bar?.props.backgroundColor).toBeUndefined();
    expect(bar?.props.tintColor).toBe("foreground");
    expect(bar?.props.minimizeBehavior).toBe("never");
    expect(bar?.props.disableTransparentOnScrollEdge).toBe(true);
    const triggers = root.container.queryAll((node) => node.type === "NativeTabTrigger");
    expect(triggers).toHaveLength(3);
    expect(triggers.map((trigger) => trigger.props.name)).toEqual(["index", "bots", "spaces"]);
    expect(triggers[0]?.props.accessibilityLabel).toBe("Inbox, 102 items need you");
    // Re-tapping the selected tab pops its native stack to the root, then scrolls the page to the top and expands
    // the large title (decision 0125, US23): the native repeated-selection effects stay enabled.
    for (const trigger of triggers) {
      expect(trigger.props.disablePopToTop).toBeFalsy();
      expect(trigger.props.disableScrollToTop).toBeFalsy();
    }
    expect(
      root.container.queryAll((node) => node.type === "NativeTabBadge")[0]?.props.children,
    ).toBe("99+");
    act(() => triggers[1]?.props.listeners.tabPress());
    expect(input.onSelect).toHaveBeenCalledWith("bots");
    act(() => triggers[2]?.props.listeners.tabPress());
    expect(input.onSelect).toHaveBeenCalledWith("spaces");
    act(() => root.unmount());
  });

  it("syncs Bots and Spaces routes when shell switches tabs and hides bar without unmounting triggers", () => {
    const root = createRoot();
    act(() =>
      root.render(
        <HomeTabContext value={{ ...props("bots"), hidden: true }}>
          <HomeTabLayout />
        </HomeTabContext>,
      ),
    );
    expect(state.router.navigate).toHaveBeenCalledWith("/bots");
    expect(root.container.queryAll((node) => node.type === "NativeTabs")[0]?.props.hidden).toBe(
      true,
    );
    expect(root.container.queryAll((node) => node.type === "NativeTabTrigger")).toHaveLength(3);
    act(() => root.unmount());
  });

  it("supplies Material 3 background and indicator on Android", () => {
    state.platform.OS = "android";
    const root = createRoot();
    act(() =>
      root.render(
        <HomeTabContext value={props()}>
          <HomeTabLayout />
        </HomeTabContext>,
      ),
    );
    const bar = root.container.queryAll((node) => node.type === "NativeTabs")[0];
    expect(bar?.props.backgroundColor).toBe("canvas");
    expect(bar?.props.indicatorColor).toBe("regular");
    expect(
      root.container.queryAll((node) => node.type === "NativeTabTrigger")[0]?.props
        .disableAutomaticContentInsets,
    ).toBe(false);
    act(() => root.unmount());
  });

  it("accepts only internal initial tab paths and blocks external deep links", () => {
    expect(redirectSystemPath({ path: "/bots", initial: true })).toBe("/bots");
    expect(redirectSystemPath({ path: "/spaces", initial: true })).toBe("/spaces");
    for (const path of [
      "sigo://add-device?code=test",
      "sigo://inbox",
      "sigo://inbox?group=attention",
      "sigo://auth/callback",
      "https://sigo.sh/terminals/t1",
    ]) {
      expect(redirectSystemPath({ path, initial: false })).toBeNull();
      expect(redirectSystemPath({ path, initial: true })).toBeNull();
    }
  });
});
