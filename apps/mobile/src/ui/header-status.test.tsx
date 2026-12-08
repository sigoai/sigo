import { act, type ReactElement } from "react";
import { Text } from "react-native";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { BottomActionBar } from "./patterns/bottom-action-bar/BottomActionBar.tsx";
import { Callout } from "./patterns/callout/Callout.tsx";
import { DegradedNotice } from "./patterns/degraded-notice/DegradedNotice.tsx";
import { EmptyState } from "./patterns/empty-state/EmptyState.tsx";
import { ErrorCard } from "./patterns/error-card/ErrorCard.tsx";
import { Header } from "./patterns/header/Header.tsx";
import { LoadingPanel } from "./patterns/loading-panel/LoadingPanel.tsx";
import { StatePanel } from "./patterns/state-panel/StatePanel.tsx";

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fg: "#ffffff",
    fgMuted: "#999999",
    danger: "#ff0000",
    fgOnDanger: "#000000",
    fgSubtle: "#777777",
    warning: "#ffaa00",
    info: "#00aaff",
    fillPrimary: "#ffffff",
    fgOnPrimary: "#000000",
  }),
}));

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function byTestID(container: TestInstance, testID: string): TestInstance {
  const match = container.queryAll((element) => element.props.testID === testID)[0];
  if (match === undefined) throw new Error(`Missing ${testID}`);
  return match;
}

describe("Header", () => {
  it("标题是 header 角色；右侧文字动作可点；sub 与搜索框渲染", async () => {
    const onPress = vi.fn();
    const onChangeText = vi.fn();
    const renderer = render(
      <Header
        title="待处理事项"
        rightLabel="刷新"
        onRightLabelPress={onPress}
        sub={<Text>分组</Text>}
        search={{ placeholder: "搜索终端", onChangeText }}
      />,
    );
    const container = renderer.container;

    expect(
      container.queryAll((element) => element.props.accessibilityRole === "header")[0]?.props
        .children,
    ).toBe("待处理事项");
    const right = container.queryAll(
      (element) =>
        element.props.accessibilityRole === "button" && element.props.accessibilityLabel === "刷新",
    )[0];
    act(() => (right?.props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);

    const search = container.queryAll((element) => element.type === "TextInput")[0];
    expect(search?.props.accessibilityLabel).toBe("搜索终端");
    act(() => (search?.props.onChangeText as (text: string) => void)("t7"));
    expect(onChangeText).toHaveBeenCalledWith("t7");

    await act(async () => renderer.unmount());
  });
});

describe("反馈状态族", () => {
  it("LoadingPanel 是 progressbar 且读屏名来自 label", async () => {
    const renderer = render(<LoadingPanel label="正在读取待处理事项" testID="loading" />);
    const panel = byTestID(renderer.container, "loading");
    expect(panel.props.accessibilityRole).toBe("progressbar");
    expect(panel.props.accessibilityLabel).toBe("正在读取待处理事项");
    expect(panel.props.accessibilityState).toEqual({ busy: true });
    await act(async () => renderer.unmount());
  });

  it("StatePanel 失败态可重试；重试按钮在途时禁用并播报", async () => {
    const onRetry = vi.fn();
    const renderer = render(
      <StatePanel
        testID="terminal-error"
        message="暂时无法读取终端"
        tone="destructive"
        onRetry={onRetry}
        isRetrying
      />,
    );
    const retry = byTestID(renderer.container, "terminal-error-retry");
    expect(retry.props.disabled).toBe(true);
    expect(byTestID(renderer.container, "terminal-error-retry-status").props.children).toBe(
      "Retrying…",
    );
    await act(async () => renderer.unmount());
  });

  it("ErrorCard / DegradedNotice 把失败说明标成 alert 并给出重试", async () => {
    const onRetry = vi.fn();
    const error = render(<ErrorCard testID="read-error" message="读取失败" onRetry={onRetry} />);
    expect(
      error.container.queryAll((element) => element.props.accessibilityRole === "alert"),
    ).toHaveLength(1);
    expect(byTestID(error.container, "read-error-retry")).toBeDefined();

    const degraded = render(
      <DegradedNotice testID="stale" message="部分数据未刷新" onRetry={onRetry} />,
    );
    expect(
      degraded.container.queryAll((element) => element.props.accessibilityLiveRegion === "polite"),
    ).not.toHaveLength(0);
    expect(byTestID(degraded.container, "stale-retry")).toBeDefined();

    await act(async () => error.unmount());
    await act(async () => degraded.unmount());
  });

  it("EmptyState 渲染标题、说明与可选动作", async () => {
    const onPress = vi.fn();
    const renderer = render(
      <EmptyState
        icon="file-tray-outline"
        title="当前没有待处理事项"
        text="新的接管请求会出现在这里。"
        action={{ label: "刷新", onPress, testID: "empty-refresh" }}
        testID="inbox-empty"
      />,
    );
    expect(byTestID(renderer.container, "inbox-empty")).toBeDefined();
    act(() => (byTestID(renderer.container, "empty-refresh").props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);
    await act(async () => renderer.unmount());
  });

  it("Callout 警告可播报；关闭按钮有具名读屏标签", async () => {
    const onDismiss = vi.fn();
    const renderer = render(
      <Callout
        tone="destructive"
        alert
        title="连接失败"
        onDismiss={onDismiss}
        dismissLabel="关闭连接错误"
        testID="connect-error"
      >
        这台电脑没有接受本次连接凭据。
      </Callout>,
    );
    expect(byTestID(renderer.container, "connect-error").props.accessibilityRole).toBe("alert");
    act(() =>
      (byTestID(renderer.container, "connect-error-dismiss").props.onPress as () => void)(),
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await act(async () => renderer.unmount());
  });

  it("BottomActionBar 在屏上计入底部安全区", async () => {
    const renderer = render(
      <BottomActionBar testID="bar">
        <Text>发送</Text>
      </BottomActionBar>,
    );
    expect(byTestID(renderer.container, "bar").props.style).toEqual({ paddingBottom: 46 });
    await act(async () => renderer.unmount());
  });
});
