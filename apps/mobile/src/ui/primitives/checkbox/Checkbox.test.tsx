import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { Checkbox } from "./Checkbox.tsx";

vi.mock("react-native", () => ({ View: "View" }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgOnPrimary: "#ON_PRIMARY" }),
}));

function render(node: ReactElement): TestInstance {
  const renderer = createRoot();
  act(() => renderer.render(node));
  return renderer.container.children[0] as TestInstance;
}

describe("Checkbox", () => {
  it("选中态：primary 实底并渲染勾；未选态：透明底 + text-3 边，无勾", () => {
    const checked = render(<Checkbox checked />);
    expect(checked.props.className).toContain("bg-fill-primary");
    expect(checked.props.className).toContain("border-fill-primary");
    const [icon] = checked.queryAll((node) => node.type === "Ionicons");
    expect(icon?.props).toMatchObject({ name: "checkmark", color: "#ON_PRIMARY" });

    const unchecked = render(<Checkbox checked={false} />);
    expect(unchecked.props.className).toContain("border-fg-subtle");
    expect(unchecked.props.className).not.toContain("bg-fill-primary");
    expect(unchecked.queryAll((node) => node.type === "Ionicons")).toHaveLength(0);
  });

  it("尺寸走枚举：md 18×18 / 勾 12，sm 14×14 / 勾 10", () => {
    const md = render(<Checkbox checked size="md" />);
    expect(md.props.className).toContain("h-[18px]");
    expect(md.queryAll((node) => node.type === "Ionicons")[0]?.props.size).toBe(12);

    const sm = render(<Checkbox checked size="sm" />);
    expect(sm.props.className).toContain("h-[14px]");
    expect(sm.queryAll((node) => node.type === "Ionicons")[0]?.props.size).toBe(10);
  });

  it("纯视觉：本体不带可点角色或读屏状态", () => {
    const box = render(<Checkbox checked />);
    expect(box.props.accessibilityRole).toBeUndefined();
    expect(box.props.accessibilityState).toBeUndefined();
  });
});
