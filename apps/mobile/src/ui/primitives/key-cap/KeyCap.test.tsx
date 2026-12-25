import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { KeyCap } from "./KeyCap.tsx";

vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fg: "#FG", accent: "#ACCENT" }),
}));

function render(node: ReactElement): TestInstance {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  const [key] = renderer.container.queryAll((element) => element.type === "Pressable");
  if (!key) throw new Error("No key");
  return key;
}

const face = (key: TestInstance) => (key.children[0] as TestInstance).props.className as string;

describe("KeyCap", () => {
  it("is a bare glyph in a 44pt slot, filled while pressed", () => {
    const onPress = vi.fn();
    const key = render(<KeyCap label="esc" onPress={onPress} />);
    expect(key.props.className).toContain("h-[44px]");
    expect(face(key)).not.toContain("bg-");
    act(() => key.props.onPressIn());
    expect(face(key)).toContain("bg-fill-key-active");
    act(() => key.props.onPressOut());
    expect(face(key)).not.toContain("bg-");
    act(() => key.props.onPress());
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("a latched key is tinted and reports selected; its label can name the glyph", () => {
    const key = render(<KeyCap label="ctrl" accessibilityLabel="Control" active />);
    expect(face(key)).toContain("bg-accent-dim");
    expect(key.props.accessibilityLabel).toBe("Control");
    expect(key.props.accessibilityState).toMatchObject({ selected: true });
  });
});
