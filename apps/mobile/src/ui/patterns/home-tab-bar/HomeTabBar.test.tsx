import { act } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HomeTabContext, type HomeTabBarProps, type HomeTabKey } from "./homeTabContext.ts";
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
  useThemeColors: () => ({ fg: "foreground", surfaceCard: "card", accentDim: "accent-dim" }),
}));

function props(selected: HomeTabKey = "inbox"): HomeTabBarProps {
  return {
    items: [
      {
        key: "inbox",
        label: "Terminals",
        icon: { sf: "tray.fill", md: "inbox" },
        badge: 102,
        badgeLabel: "102 items need you",
      },
      {
        key: "bots",
        label: "Bots",
        icon: { sf: "circle.hexagongrid.fill", md: "hub" },
      },
      { key: "tasks", label: "Tasks", icon: { sf: "checkmark.circle", md: "task_alt" } },
      {
        key: "search",
        label: "Search",
        icon: { sf: "magnifyingglass", md: "search" },
        role: "search",
      },
    ],
    selected,
    onSelect: vi.fn(),
    pages: { inbox: null, bots: null, tasks: null, search: null },
  };
}

beforeEach(() => {
  state.platform.OS = "ios";
  state.pathname = "/";
  state.router.navigate.mockClear();
});

describe("HomeTabBar native tab navigation", () => {
  it("delegates glass and selection to iOS, forwards tab presses, and caps badge at 99+", () => {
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
    expect(triggers).toHaveLength(4);
    expect(triggers.map(({ props }) => props.name)).toEqual(["index", "bots", "tasks", "search"]);
    // The iPhone draws the tab with this role apart from the others.
    expect(triggers.map(({ props }) => props.role)).toEqual([
      undefined,
      undefined,
      undefined,
      "search",
    ]);
    expect(triggers[0]?.props.accessibilityLabel).toBe("Terminals, 102 items need you");
    // Re-tapping the selected tab pops its native stack to the root, then scrolls the page to the top and expands
    // the large title (decision 0126, US23): the native repeated-selection effects stay enabled.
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
    expect(input.onSelect).toHaveBeenCalledWith("tasks");
    act(() => root.unmount());
  });

  it("goes to the tab that the shell chooses and hides bar without unmounting triggers", () => {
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
    expect(root.container.queryAll((node) => node.type === "NativeTabTrigger")).toHaveLength(4);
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
    expect(bar?.props.backgroundColor).toBe("card");
    expect(bar?.props.indicatorColor).toBe("accent-dim");
    expect(
      root.container.queryAll((node) => node.type === "NativeTabTrigger")[0]?.props
        .disableAutomaticContentInsets,
    ).toBe(false);
    act(() => root.unmount());
  });

  it("accepts only internal initial tab paths and blocks external deep links", () => {
    expect(redirectSystemPath({ path: "/bots", initial: true })).toBe("/bots");
    expect(redirectSystemPath({ path: "/tasks", initial: true })).toBe("/tasks");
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
