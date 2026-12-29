import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { Slider } from "./Slider.tsx";

vi.mock("react-native", () => ({ View: "View" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ accent: "#ACCENT", fillStrong: "#STRONG" }),
}));

function render(value: number) {
  const onChange = vi.fn();
  const renderer = createRoot();
  act(() =>
    renderer.render(
      <Slider
        value={value}
        min={10}
        max={20}
        width={100}
        onChange={onChange}
        accessibilityLabel="Size"
        testID="size"
      />,
    ),
  );
  const slider = renderer.container.queryAll(({ props }) => props.testID === "size")[0];
  if (!slider) throw new Error("Slider not rendered");
  return { slider, onChange };
}

it("answers a drag with whole numbers inside the range, and only when the number changes", () => {
  const { slider, onChange } = render(13);
  const drag = (locationX: number) => {
    act(() => slider.props.onResponderMove({ nativeEvent: { locationX } }));
  };
  drag(32);
  expect(onChange).not.toHaveBeenCalled();
  drag(58);
  expect(onChange).toHaveBeenLastCalledWith(16);
  drag(-20);
  expect(onChange).toHaveBeenLastCalledWith(10);
  drag(400);
  expect(onChange).toHaveBeenLastCalledWith(20);
});

it("is adjustable by a screen reader, one step at a time and not past the end", () => {
  const { slider, onChange } = render(20);
  expect(slider.props.accessibilityRole).toBe("adjustable");
  expect(slider.props.accessibilityValue).toEqual({ min: 10, max: 20, now: 20 });
  const step = (actionName: string) => {
    act(() => slider.props.onAccessibilityAction({ nativeEvent: { actionName } }));
  };
  step("increment");
  expect(onChange).not.toHaveBeenCalled();
  step("decrement");
  expect(onChange).toHaveBeenCalledExactlyOnceWith(19);
});
