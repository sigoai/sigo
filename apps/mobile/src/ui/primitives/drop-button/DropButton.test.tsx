// DropButton: with `onPress` = tappable button (testID / accessibilityLabel passed through); without `onPress` = purely visual menu trigger.
import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { DropButton } from "./DropButton.tsx";

vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgSubtle: "#6b7280" }),
}));

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

describe("DropButton", () => {
  it("可点形态：按钮语义、testID / 读屏名透传，点按回调", () => {
    const onPress = vi.fn();
    const renderer = render(
      <DropButton label="TVL" onPress={onPress} testID="sort" accessibilityLabel="Sort by" />,
    );
    const [button] = renderer.container.queryAll((node) => node.type === "Pressable");
    expect(button?.props).toMatchObject({
      testID: "sort",
      accessibilityRole: "button",
      accessibilityLabel: "Sort by",
    });
    act(() => (button?.props as { onPress: () => void }).onPress());
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("纯视觉形态：不渲染 Pressable，文案照常", () => {
    const renderer = render(<DropButton label="资金费率" />);
    expect(renderer.container.queryAll((node) => node.type === "Pressable")).toHaveLength(0);
    const [label] = renderer.container.queryAll((node) => node.type === "Text");
    expect(label?.children.join("")).toBe("资金费率");
  });
});
