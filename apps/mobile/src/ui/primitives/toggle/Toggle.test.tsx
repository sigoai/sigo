import { act } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { Toggle } from "./Toggle.tsx";

vi.mock("react-native", () => ({ Pressable: "Pressable", View: "View" }));
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView" },
  cubicBezier: (...points: number[]) => points,
  Easing: { bezier: () => "bezier" },
}));
vi.mock("../icon/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    accent: "#ACCENT",
    fgMuted: "#MUTED",
    fgOnAccent: "#ON_ACCENT",
    fillSwitchOn: "#TRACK_ON",
    fillKeyActive: "#TRACK_OFF",
  }),
}));

function render(on: boolean, onChange = vi.fn(), disabled = false) {
  const renderer = createRoot();
  act(() =>
    renderer.render(
      <Toggle
        on={on}
        onChange={onChange}
        disabled={disabled}
        accessibilityLabel="确认下单"
        testID="pref-confirm"
      />,
    ),
  );
  return { renderer, onChange };
}

function findByTestId(container: TestInstance, testID: string): TestInstance {
  const matches = container.queryAll((element) => element.props.testID === testID);
  expect(matches).toHaveLength(1);
  const match = matches[0];
  if (match === undefined) throw new Error(`Missing testID: ${testID}`);
  return match;
}

describe("Toggle", () => {
  it("本体是带可访问名称的 switch，开合态进 accessibilityState", async () => {
    const { renderer } = render(true);

    const control = findByTestId(renderer.container, "pref-confirm");
    expect(control.type).toBe("Pressable");
    expect(control.props.accessibilityRole).toBe("switch");
    expect(control.props.accessibilityLabel).toBe("确认下单");
    expect(control.props.accessibilityState).toEqual({ checked: true, disabled: false });
    // Track is 52x32; hitSlop expands the touch target to 48.
    expect(control.props.hitSlop).toBe(8);

    await act(async () => renderer.unmount());
  });

  it("滑块 testID 带开合态后缀，颜色跟 token", async () => {
    const onRenderer = render(true).renderer;
    const onTrack = onRenderer.container.queryAll((element) => element.type === "AnimatedView")[0]
      ?.props.style as { backgroundColor: string };
    expect(onTrack.backgroundColor).toBe("#TRACK_ON");
    const onThumb = findByTestId(onRenderer.container, "pref-confirm-on").props.style as {
      backgroundColor: string;
      width: number;
    };
    expect(onThumb.backgroundColor).toBe("#ON_ACCENT");
    expect(onThumb.width).toBe(24);
    expect(onRenderer.container.queryAll((element) => element.type === "Icon")).toHaveLength(1);
    await act(async () => onRenderer.unmount());

    const offRenderer = render(false).renderer;
    const offTrack = offRenderer.container.queryAll((element) => element.type === "AnimatedView")[0]
      ?.props.style as { backgroundColor: string };
    expect(offTrack.backgroundColor).toBe("#TRACK_OFF");
    const offThumb = findByTestId(offRenderer.container, "pref-confirm-off").props.style as {
      backgroundColor: string;
    };
    expect(offThumb.backgroundColor).toBe("#MUTED");
    expect(offRenderer.container.queryAll((element) => element.type === "Icon")).toHaveLength(0);
    await act(async () => offRenderer.unmount());
  });

  it("点按派发取反值", async () => {
    const off = render(false);
    act(() => findByTestId(off.renderer.container, "pref-confirm").props.onPress());
    expect(off.onChange).toHaveBeenCalledExactlyOnceWith(true);
    await act(async () => off.renderer.unmount());

    const on = render(true);
    act(() => findByTestId(on.renderer.container, "pref-confirm").props.onPress());
    expect(on.onChange).toHaveBeenCalledExactlyOnceWith(false);
    await act(async () => on.renderer.unmount());
  });

  it("disabled 不可点、半透明并报 disabled", async () => {
    const { renderer } = render(false, vi.fn(), true);
    const control = findByTestId(renderer.container, "pref-confirm");
    expect(control.props.disabled).toBe(true);
    expect(control.props.accessibilityState).toEqual({ checked: false, disabled: true });
    expect(String(control.props.className)).toContain("opacity-50");
    await act(async () => renderer.unmount());
  });
});
