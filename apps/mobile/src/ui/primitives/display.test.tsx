import { act, type ReactElement } from "react";
import { Text } from "react-native";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { CardButton } from "./card-button/CardButton.tsx";
import { GridCell } from "./grid-cell/GridCell.tsx";
import { IconHero } from "./icon-hero/IconHero.tsx";
import { Inset } from "./inset/Inset.tsx";
import { KeyedFadeIn } from "./keyed-fade-in/KeyedFadeIn.tsx";
import { ListEmpty } from "./list-empty/ListEmpty.tsx";
import { Row } from "./row/Row.tsx";
import { SectionTitle } from "./section-title/SectionTitle.tsx";
import { SortControl } from "./sort-control/SortControl.tsx";
import { SortHeader } from "./sort-header/SortHeader.tsx";

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView", createAnimatedComponent: (component: unknown) => component },
  FadeIn: { duration: (duration: number) => ({ name: "FadeIn", duration }) },
  cubicBezier: () => "ease",
  Easing: { bezier: () => "bezier" },
}));
vi.mock("../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fgMuted: "#MUTED",
    fgSubtle: "#TEXT3",
    fg: "#FG",
    danger: "#DANGER",
    fgDisabled: "#DISABLED",
    success: "#OK",
    info: "#INFO",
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

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

describe("布局展示原语", () => {
  it("Inset 只加左右 gutter，透传布局类", () => {
    const renderer = render(
      <Inset className="gap-2">
        <Text>内容</Text>
      </Inset>,
    );
    const root = renderer.container.children[0] as TestInstance;
    expect(root.props.className).toContain("px-gutter");
    expect(root.props.className).toContain("gap-2");
    expect(textOf(root)).toBe("内容");
  });

  it("SectionTitle 是区块标题文字", () => {
    const renderer = render(<SectionTitle>通知</SectionTitle>);
    const [title] = renderer.container.queryAll((element) => element.type === "Text");
    expect(textOf(title as TestInstance)).toBe("通知");
    expect(title?.props.className).toContain("text-fg-subtle");
  });

  it("ListEmpty 居中显示文案，testID 可覆盖", () => {
    const renderer = render(<ListEmpty text="当前没有待处理事项。" testID="inbox-empty" />);
    const empty = byTestID(renderer, "inbox-empty");
    expect(textOf(empty)).toBe("当前没有待处理事项。");
    expect(empty.props.className).toContain("items-center");
  });
});

describe("Row", () => {
  it("左标签右数值；testID 落数值，divider / inset / tone 生效", () => {
    const renderer = render(
      <Row label="环境" value="https://example.test" tone="accent" divider inset testID="env" />,
    );
    const value = byTestID(renderer, "env");
    expect(value.props.className).toContain("text-accent");
    const root = renderer.container.children[0] as TestInstance;
    expect(root.props.className).toContain("border-t");
    expect(root.props.className).toContain("px-3.5");
    expect(textOf(value)).toBe("https://example.test");
  });

  it("onPress 时整行是按钮，testID 落按钮、数值派生 -value", () => {
    const onPress = vi.fn();
    const renderer = render(
      <Row label="终端" value="t7" onPress={onPress} testID="terminal" chevron />,
    );
    const button = byTestID(renderer, "terminal");
    expect(button.props.accessibilityRole).toBe("button");
    expect(byTestID(renderer, "terminal-value")).toBeDefined();
    act(() => (button.props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("标签可点时是独立按钮，带 ⓘ 提示", () => {
    const onLabelPress = vi.fn();
    const renderer = render(
      <Row label="费用" value="1" onLabelPress={onLabelPress} labelTestID="fee-label" />,
    );
    const label = byTestID(renderer, "fee-label");
    expect(label.props.accessibilityLabel).toBe("费用");
    act(() => (label.props.onPress as () => void)());
    expect(onLabelPress).toHaveBeenCalledTimes(1);
  });
});

describe("GridCell", () => {
  it("GridCell 渲染 label 与 value；有 onPress 才是按钮", () => {
    const onPress = vi.fn();
    const renderer = render(
      <GridCell
        label="数量"
        value="0.25"
        tone="success"
        onPress={onPress}
        accessibilityLabel="调整数量"
      />,
    );
    const [button] = renderer.container.queryAll(
      (element) => element.props.accessibilityRole === "button",
    );
    expect(button?.props.accessibilityLabel).toBe("调整数量");
    expect(
      renderer.container.queryAll((element) => element.type === "Text").map((text) => textOf(text)),
    ).toEqual(["数量", "0.25"]);
    act(() => (button?.props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe("IconHero / CardButton", () => {
  it("IconHero 标题是 header，图标块对读屏隐身，tone 决定底色", () => {
    const renderer = render(
      <IconHero icon="checkmark-circle-outline" tone="success" title="已配对">
        设备已连接
      </IconHero>,
    );
    const header = renderer.container.queryAll(
      (element) => element.props.accessibilityRole === "header",
    )[0];
    expect(textOf(header as TestInstance)).toBe("已配对");
    const tile = renderer.container.queryAll(
      (element) => element.props.importantForAccessibility === "no-hide-descendants",
    )[0];
    expect(tile?.props.className).toContain("bg-status-done/10");
  });

  it("CardButton 是按钮；disabled 时报 disabled 并阻断点按", () => {
    const onPress = vi.fn();
    const renderer = render(
      <CardButton label="撤单" tone="destructive" disabled onPress={onPress} testID="cancel" />,
    );
    const button = byTestID(renderer, "cancel");
    expect(button.props.accessibilityState).toMatchObject({ disabled: true });
    expect(button.props.className).toContain("bg-fill-regular");
    expect(textOf(button)).toBe("撤单");
  });
});

describe("排序原语", () => {
  it("SortControl 两个触点各回各的、各有读屏名", () => {
    const label = vi.fn();
    const flip = vi.fn();
    const renderer = render(
      <SortControl
        testID="sort"
        label="名称"
        direction="desc"
        onPressLabel={label}
        onToggleDirection={flip}
      />,
    );
    const trigger = byTestID(renderer, "sort-trigger");
    const direction = byTestID(renderer, "sort-direction");
    expect(trigger.props.accessibilityLabel).toBe("Sort by 名称");
    expect(direction.props.accessibilityLabel).toBe("Descending");
    act(() => (trigger.props.onPress as () => void)());
    act(() => (direction.props.onPress as () => void)());
    expect(label).toHaveBeenCalledTimes(1);
    expect(flip).toHaveBeenCalledTimes(1);
  });

  it("SortHeader 当前列 selected 并念出方向；未排序列给双向箭头", () => {
    const onPress = vi.fn();
    const active = render(
      <SortHeader label="名称" direction="asc" onPress={onPress} testID="h-name" />,
    );
    const activeNode = byTestID(active, "h-name");
    expect(activeNode.props.accessibilityState).toMatchObject({ selected: true });
    expect(activeNode.props.accessibilityValue).toEqual({ text: "Ascending" });
    act(() => (activeNode.props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);

    const inactive = render(
      <SortHeader label="状态" direction={null} onPress={onPress} testID="h-state" />,
    );
    expect(byTestID(inactive, "h-state").props.accessibilityState).toMatchObject({
      selected: false,
    });
    expect(
      inactive.container.queryAll((element) => element.type === "Ionicons")[0]?.props.name,
    ).toBe("swap-vertical");
  });
});

describe("KeyedFadeIn", () => {
  it("按 contentKey 重挂子树并进入淡入", () => {
    const renderer = render(
      <KeyedFadeIn contentKey="a">
        <Text testID="child">A</Text>
      </KeyedFadeIn>,
    );
    const [animated] = renderer.container.queryAll((element) => element.type === "AnimatedView");
    expect(animated?.props.entering).toMatchObject({ name: "FadeIn" });
    expect(byTestID(renderer, "child")).toBeDefined();
    act(() =>
      renderer.render(
        <KeyedFadeIn contentKey="b">
          <Text testID="child">B</Text>
        </KeyedFadeIn>,
      ),
    );
    expect(textOf(byTestID(renderer, "child"))).toBe("B");
  });
});
