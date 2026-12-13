import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { Toggle } from "./Toggle.ios.tsx";

vi.mock("react-native", () => ({ Switch: "Switch" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fillSwitchOff: "#TRACK_OFF",
    fillSwitchOn: "#TRACK_ON",
  }),
}));

describe("Toggle (iOS native Switch)", () => {
  it("renders native Switch with token track colors, accessibility metadata, and change forwarding", async () => {
    const onChange = vi.fn();
    const renderer = createRoot();
    act(() =>
      renderer.render(
        <Toggle
          on
          onChange={onChange}
          accessibilityLabel="Done notifications"
          testID="pref-done"
        />,
      ),
    );

    const nativeSwitch = renderer.container.queryAll((node) => node.type === "Switch")[0];
    expect(nativeSwitch?.props).toMatchObject({
      testID: "pref-done",
      value: true,
      disabled: false,
      trackColor: { false: "#TRACK_OFF", true: "#TRACK_ON" },
      ios_backgroundColor: "#TRACK_OFF",
      accessibilityRole: "switch",
      accessibilityLabel: "Done notifications",
      accessibilityState: { checked: true, disabled: false },
    });

    act(() => (nativeSwitch?.props.onValueChange as (next: boolean) => void)(false));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(false);
    await act(async () => renderer.unmount());
  });

  it("forwards disabled state to native Switch", async () => {
    const renderer = createRoot();
    act(() =>
      renderer.render(
        <Toggle
          on={false}
          onChange={vi.fn()}
          disabled
          accessibilityLabel="Disabled toggle"
          testID="pref-disabled"
        />,
      ),
    );
    const nativeSwitch = renderer.container.queryAll((node) => node.type === "Switch")[0];
    expect(nativeSwitch?.props.disabled).toBe(true);
    expect(nativeSwitch?.props.accessibilityState).toEqual({ checked: false, disabled: true });
    await act(async () => renderer.unmount());
  });
});
