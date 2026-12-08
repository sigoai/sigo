import { act, type ReactElement } from "react";
import { View } from "react-native";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { QrCard } from "./QrCard.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-qrcode-styled", () => ({ default: "QRCodeStyled" }));

function render(node: ReactElement): Root {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function byType(renderer: Root, type: string): TestInstance[] {
  return renderer.container.queryAll((element) => element.type === type);
}

describe("QrCard", () => {
  const VALUE = "0x7fEA000000000000000000000000000000000001";

  it("原文进码，码点近黑；对读屏隐身", () => {
    const renderer = render(<QrCard value={VALUE} testID="qr" />);
    const code = byType(renderer, "QRCodeStyled")[0];
    expect(code?.props).toMatchObject({ data: VALUE, color: "#0A0C0D", size: 140 });
    const card = renderer.container.queryAll((element) => element.props.testID === "qr")[0];
    expect(card?.props.accessibilityElementsHidden).toBe(true);
  });

  it("size=lg 码面 196；logo 在中心层且不吃触摸", () => {
    const renderer = render(<QrCard value={VALUE} size="lg" logo={<View />} />);
    expect(byType(renderer, "QRCodeStyled")[0]?.props.size).toBe(196);
    expect(
      renderer.container.queryAll((element) => element.props.pointerEvents === "none"),
    ).toHaveLength(1);
  });
});
