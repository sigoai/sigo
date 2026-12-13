// HoldButton: local press-and-hold timer, submits once on completion; cancels on release/disabled; hides progress layer while loading.
import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HoldButton } from "./HoldButton.tsx";

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView" },
  cubicBezier: (...points: number[]) => points,
  Easing: { bezier: () => "bezier" },
}));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgOnPrimary: "#ON_PRIMARY" }),
}));

function render(node: ReactElement): TestInstance {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer.container;
}

function button(container: TestInstance): TestInstance {
  const [match] = container.queryAll((el) => el.props.accessibilityRole === "button");
  if (match === undefined) throw new Error("Missing button");
  return match;
}

function byTestID(container: TestInstance, testID: string): TestInstance | undefined {
  return container.queryAll((el) => el.props.testID === testID)[0];
}

const noop = () => undefined;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("HoldButton", () => {
  it("按住满时长提交一次；松手后不再提交", () => {
    const onConfirm = vi.fn();
    const container = render(
      <HoldButton testID="hold" duration={900} onConfirm={onConfirm}>
        按住确认
      </HoldButton>,
    );

    act(() => button(container).props.onPressIn());
    expect(byTestID(container, "hold-progress")?.props.style).toMatchObject({ width: "100%" });

    act(() => vi.advanceTimersByTime(900));
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(byTestID(container, "hold-progress")?.props.style).toMatchObject({ width: "0%" });

    act(() => button(container).props.onPressOut());
    act(() => vi.advanceTimersByTime(2000));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("未满时长松手即取消，不提交", () => {
    const onConfirm = vi.fn();
    const container = render(
      <HoldButton testID="hold" duration={900} onConfirm={onConfirm}>
        按住确认
      </HoldButton>,
    );

    act(() => button(container).props.onPressIn());
    act(() => vi.advanceTimersByTime(400));
    act(() => button(container).props.onPressOut());
    act(() => vi.advanceTimersByTime(2000));

    expect(onConfirm).not.toHaveBeenCalled();
    expect(byTestID(container, "hold-progress")?.props.style).toMatchObject({ width: "0%" });
  });

  it("裁切只落在进度层：外层不 overflow-hidden，Button 的 hitSlop 才能补到 44", () => {
    const container = render(
      <HoldButton testID="hold" size="small" duration={900} onConfirm={noop}>
        按住
      </HoldButton>,
    );

    const [root] = container.children as TestInstance[];
    expect(root?.props.className).not.toContain("overflow-hidden");
    expect(button(container).props.hitSlop).toMatchObject({ top: 8, bottom: 8 });
    const clip = byTestID(container, "hold-progress-clip");
    expect(clip?.props.className).toContain("overflow-hidden");
    expect(clip?.props.pointerEvents).toBe("none");
    expect(clip?.props.style).toMatchObject({ borderRadius: 14 });
  });

  it("loading：按不动、读屏报 busy，进度层收起", () => {
    const onConfirm = vi.fn();
    const container = render(
      <HoldButton testID="hold" loading duration={900} onConfirm={onConfirm}>
        按住确认
      </HoldButton>,
    );

    expect(button(container).props.disabled).toBe(true);
    expect(button(container).props.accessibilityState).toMatchObject({ busy: true });
    expect(byTestID(container, "hold-progress")).toBeUndefined();

    act(() => button(container).props.onPressIn());
    act(() => vi.advanceTimersByTime(900));
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
