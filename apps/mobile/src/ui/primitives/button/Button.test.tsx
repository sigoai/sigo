import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { Button } from "./Button.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgOnPrimary: "#fff", fgOnAccent: "#0B0B0D" }),
}));

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

describe("Button", () => {
  it("暴露 button role、无障碍名和禁用状态", async () => {
    const renderer = render(
      <Button accessibilityLabel="配对" disabled>
        配对
      </Button>,
    );
    const button = renderer.container.queryAll(
      (element) => element.props.accessibilityRole === "button",
    )[0];

    expect(button?.props.accessibilityLabel).toBe("配对");
    expect(button?.props.accessibilityState).toMatchObject({ disabled: true });

    await act(async () => renderer.unmount());
  });

  it("默认是 accent 填充（主 CTA）", async () => {
    const renderer = render(<Button>继续</Button>);
    const button = renderer.container.queryAll(
      (element) => element.props.accessibilityRole === "button",
    )[0];
    expect(button?.props.className).toContain("bg-accent");
    const label = renderer.container.queryAll((element) => element.type === "Text")[0];
    expect(label?.props.className).toContain("text-fg-on-accent");
    await act(async () => renderer.unmount());
  });

  it("underlines the link label and leaves the ghost label plain", async () => {
    const renderer = render(
      <>
        <Button variant="link">Learn more</Button>
        <Button variant="ghost">Cancel</Button>
      </>,
    );
    const [link, ghost] = renderer.container.queryAll((element) => element.type === "Text");
    expect(String(link?.props.className).split(" ")).toContain("underline");
    expect(String(ghost?.props.className).split(" ")).not.toContain("underline");
    await act(async () => renderer.unmount());
  });
});
