import { act, createElement, type ReactElement, useRef } from "react";
import { Text } from "react-native";
import type PagerView from "react-native-pager-view";
import { useSharedValue } from "react-native-reanimated";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PullRefreshControl } from "./pull-refresh-control/PullRefreshControl.tsx";
import { SwipeActions } from "./swipe-actions/SwipeActions.tsx";
import { SwipePager } from "./swipe-pager/SwipePager.tsx";
import { useCopy } from "./use-copy/useCopy.ts";

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  setStringAsync: vi.fn<(value: string) => Promise<boolean>>(),
  remapProps: vi.fn(),
}));

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  RefreshControl: "RefreshControl",
  Text: "Text",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.setStringAsync }));
vi.mock("nativewind", () => ({ remapProps: mocks.remapProps }));
vi.mock("@shopify/flash-list", () => ({ FlashList: "FlashList" }));
vi.mock("react-native-pager-view", () => ({ default: "PagerView" }));
vi.mock("react-native-reanimated", () => ({
  default: {
    View: "AnimatedView",
    createAnimatedComponent: (component: unknown) => component,
  },
  FadeIn: { duration: (duration: number) => ({ name: "FadeIn", duration }) },
  cubicBezier: () => "ease",
  useAnimatedStyle: (read: () => object) => ({ read }),
  useEvent: (handler: unknown) => handler,
  useSharedValue: <T,>(value: T) => ({ value, set: (next: T) => (value = next) }),
}));
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: function Swipeable({
    renderRightActions,
    renderLeftActions,
    children,
    testID,
  }: {
    renderRightActions?: (p: unknown, t: unknown, m: { close: () => void }) => ReactElement;
    renderLeftActions?: (p: unknown, t: unknown, m: { close: () => void }) => ReactElement;
    children: ReactElement;
    testID?: string;
  }) {
    return createElement(
      "Swipeable",
      { testID },
      renderLeftActions?.({ value: 1 }, { value: 0 }, { close: mocks.close }),
      renderRightActions?.({ value: 1 }, { value: 0 }, { close: mocks.close }),
      children,
    );
  },
}));
vi.mock("../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fgOnPrimary: "#ONPRIMARY",
    fgMuted: "#MUTED",
    surfaceCard: "#CARD",
  }),
}));

function render(node: ReactElement): Root {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function byTestID(renderer: Root, testID: string): TestInstance {
  const matches = renderer.container.queryAll((element) => element.props.testID === testID);
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

beforeEach(() => {
  mocks.close.mockReset();
  mocks.setStringAsync.mockReset().mockResolvedValue(true);
});

describe("SwipeActions", () => {
  it("左右动作都渲染成带读屏名的键；tone 决定底色，点键先收回再回调", () => {
    const onDelete = vi.fn();
    const onReply = vi.fn();
    const renderer = render(
      <SwipeActions
        testID="row"
        leadingActions={[
          {
            key: "reply",
            label: "回复",
            icon: "arrow-undo-outline",
            tone: "accent",
            onPress: onReply,
          },
        ]}
        actions={[
          {
            key: "delete",
            label: "删除",
            icon: "trash-outline",
            tone: "destructive",
            onPress: onDelete,
          },
        ]}
      >
        <Text testID="content">内容</Text>
      </SwipeActions>,
    );
    expect(byTestID(renderer, "content")).toBeDefined();
    const remove = byTestID(renderer, "row-delete");
    expect(remove.props.accessibilityLabel).toBe("删除");
    expect(remove.props.className).toContain("bg-danger");
    act(() => (remove.props.onPress as () => void)());
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);

    act(() => (byTestID(renderer, "row-reply").props.onPress as () => void)());
    expect(mocks.close).toHaveBeenCalledTimes(2);
    expect(onReply).toHaveBeenCalledTimes(1);
  });
});

describe("PullRefreshControl", () => {
  it("刷新受控、主题色写入两端 prop，点按直接回调", () => {
    const onRefresh = vi.fn();
    const renderer = render(<PullRefreshControl refreshing={false} onRefresh={onRefresh} />);
    const [control] = renderer.container.queryAll((element) => element.type === "RefreshControl");
    expect(control?.props).toMatchObject({
      refreshing: false,
      tintColor: "#MUTED",
      colors: ["#MUTED"],
      progressBackgroundColor: "#CARD",
    });
    act(() => (control?.props.onRefresh as () => void)());
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe("SwipePager", () => {
  it("只挂选中页 ± 1；非选中页退出 a11y 树", () => {
    function Harness() {
      const pagerRef = useRef<PagerView | null>(null);
      const position = useSharedValue(1);
      return (
        <SwipePager
          values={["a", "b", "c", "d"]}
          pagerRef={pagerRef}
          binding={{
            position,
            selectedIndex: 1,
            onPageScroll: undefined,
            onPageSelected: vi.fn(),
          }}
          renderPage={(value) => <Text testID={`page-${value}`}>{value}</Text>}
          testID="pager"
        />
      );
    }
    const renderer = render(<Harness />);
    expect(byTestID(renderer, "pager-page-a")).toBeDefined();
    expect(byTestID(renderer, "pager-page-b")).toBeDefined();
    expect(byTestID(renderer, "pager-page-c")).toBeDefined();
    expect(
      renderer.container.queryAll((element) => element.props.testID === "pager-page-d"),
    ).toHaveLength(0);
    expect(byTestID(renderer, "pager-page-a").props.accessibilityElementsHidden).toBe(true);
    expect(byTestID(renderer, "pager-page-b").props.accessibilityElementsHidden).toBe(false);
  });
});

describe("FlashList", () => {
  it("导出原组件并给 FlashList 注册 NativeWind className 映射", async () => {
    const module = await import("./flash-list/FlashList.ts");
    expect(mocks.remapProps).toHaveBeenCalledWith("FlashList", {
      className: "style",
      contentContainerClassName: "contentContainerStyle",
      ListHeaderComponentClassName: "ListHeaderComponentStyle",
      ListFooterComponentClassName: "ListFooterComponentStyle",
    });
    expect(module.FlashList).toBe("FlashList");
  });
});

describe("useCopy", () => {
  function Probe() {
    return createElement("CopyProbe", useCopy());
  }

  it("复制成功记值，计时结束后清空", async () => {
    vi.useFakeTimers();
    const renderer = createRoot();
    await act(async () => renderer.render(<Probe />));
    const api = () =>
      renderer.container.queryAll((node) => node.type === "CopyProbe")[0]?.props as ReturnType<
        typeof useCopy
      >;
    await act(async () => api().copy("abc"));
    expect(mocks.setStringAsync).toHaveBeenCalledWith("abc");
    expect(api().isCopied("abc")).toBe(true);
    expect(api().isCopied("other")).toBe(false);
    await act(async () => vi.advanceTimersByTime(1400));
    expect(api().isCopied("abc")).toBe(false);
    await act(async () => renderer.unmount());
    vi.useRealTimers();
  });

  it("写入失败保留错误值并清掉已复制态", async () => {
    mocks.setStringAsync.mockResolvedValue(false);
    const renderer = createRoot();
    await act(async () => renderer.render(<Probe />));
    const api = () =>
      renderer.container.queryAll((node) => node.type === "CopyProbe")[0]?.props as ReturnType<
        typeof useCopy
      >;
    await act(async () => api().copy("abc"));
    expect(api().isCopied("abc")).toBe(false);
    expect(api().error).toBe("abc");
    await act(async () => renderer.unmount());
  });
});
