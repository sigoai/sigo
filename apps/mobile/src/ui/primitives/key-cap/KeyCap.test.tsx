import { act } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { MIN_HIT_TARGET } from "../../foundation/hitTarget.ts";
import { KeyCap } from "./KeyCap.tsx";

vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text" }));

function byTestID(container: TestInstance, testID: string): TestInstance {
  const match = container.queryAll((element) => element.props.testID === testID)[0];
  if (match === undefined) throw new Error(`Missing ${testID}`);
  return match;
}

describe("KeyCap", () => {
  it("平时 key 底、锁定 key-active 底并报 selected，读屏名可覆盖字形", async () => {
    const onPress = vi.fn();
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <>
          <KeyCap testID="esc" label="esc" onPress={onPress} />
          <KeyCap testID="ctrl" label="⌃" accessibilityLabel="Control" active />
        </>,
      ),
    );
    const esc = byTestID(renderer.container, "esc");
    expect(esc.props.className).toContain("bg-fill-key ");
    expect(esc.props.accessibilityLabel).toBe("esc");
    act(() => esc.props.onPress());
    expect(onPress).toHaveBeenCalledOnce();

    const ctrl = byTestID(renderer.container, "ctrl");
    expect(ctrl.props.className).toContain("bg-fill-key-active");
    expect(ctrl.props.accessibilityLabel).toBe("Control");
    expect(ctrl.props.accessibilityState).toMatchObject({ selected: true });
    await act(async () => renderer.unmount());
  });

  it("36pt 键面经 hitSlop 补足最小触达面", async () => {
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<KeyCap testID="tab" label="⇥" accessibilityLabel="Tab" />));
    const { hitSlop } = byTestID(renderer.container, "tab").props;
    expect(36 + 2 * hitSlop).toBeGreaterThanOrEqual(MIN_HIT_TARGET);
    await act(async () => renderer.unmount());
  });
});
