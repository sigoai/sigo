import { act, type ReactElement } from "react";
import { Text } from "react-native";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { supportsLiquidGlass } from "./foundation/liquidGlass.ts";
import { ContentScrollAnchor } from "./infra/content-scroll-anchor/ContentScrollAnchor.tsx";
import { DrawerEdgeHost } from "./infra/drawer-edge/DrawerEdgeHost.tsx";
import { Screen } from "./infra/screen/Screen.tsx";
import { GlassBackdrop } from "./primitives/glass-backdrop/GlassBackdrop.tsx";
import { GlassIconButton } from "./primitives/glass-icon-button/GlassIconButton.tsx";
import { HeaderCapsuleButton } from "./primitives/header-capsule-button/HeaderCapsuleButton.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  StyleSheet: {
    absoluteFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  },
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fg: "#ffffff",
    fgOnPrimary: "#000000",
    fgDisabled: "#777777",
    fillPrimary: "#ffffff",
  }),
}));

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function byTestID(container: TestInstance, testID: string): TestInstance {
  const match = container.queryAll((element) => element.props.testID === testID)[0];
  if (match === undefined) throw new Error(`Missing ${testID}`);
  return match;
}

describe("平台退化", () => {
  it("supportsLiquidGlass 只对 iOS 26+ 为真", () => {
    expect(supportsLiquidGlass({ OS: "ios", Version: 26 })).toBe(true);
    expect(supportsLiquidGlass({ OS: "ios", Version: "26.1" })).toBe(true);
    expect(supportsLiquidGlass({ OS: "ios", Version: 18 })).toBe(false);
    expect(supportsLiquidGlass({ OS: "android", Version: 36 })).toBe(false);
  });

  it("GlassBackdrop 退化不空白：铺 float 实色并沿用形状圆角", async () => {
    const renderer = render(<GlassBackdrop shape={{ cornerRadius: 20 }} />);
    const view = renderer.container.queryAll((element) => element.type === "View")[0];
    expect(view?.props.className).toContain("bg-surface-float");
    expect(view?.props.pointerEvents).toBe("none");
    expect(view?.props.style).toContainEqual({ borderRadius: 20 });
    await act(async () => renderer.unmount());
  });

  it("GlassIconButton / HeaderCapsuleButton 退化仍可点且有读屏名", async () => {
    const onGlass = vi.fn();
    const onCapsule = vi.fn();
    const renderer = render(
      <>
        <GlassIconButton
          name="close"
          accessibilityLabel="关闭面板"
          onPress={onGlass}
          variant="prominent"
          testID="glass-close"
        />
        <HeaderCapsuleButton accessibilityLabel="切换终端" onPress={onCapsule} testID="capsule">
          <Text>t7</Text>
        </HeaderCapsuleButton>
      </>,
    );
    const glass = byTestID(renderer.container, "glass-close");
    expect(glass.props.accessibilityRole).toBe("button");
    expect(glass.props.accessibilityLabel).toBe("关闭面板");
    expect(String(glass.props.className)).toContain("bg-fill-primary");
    act(() => (glass.props.onPress as () => void)());

    const capsule = byTestID(renderer.container, "capsule");
    expect(capsule.props.accessibilityLabel).toBe("切换终端");
    act(() => (capsule.props.onPress as () => void)());

    expect(onGlass).toHaveBeenCalledTimes(1);
    expect(onCapsule).toHaveBeenCalledTimes(1);
    await act(async () => renderer.unmount());
  });

  it("Screen / ContentScrollAnchor / DrawerEdgeHost 在两端都渲染子树", async () => {
    const renderer = render(
      <Screen surface="grouped" testID="settings-screen">
        <ContentScrollAnchor>
          <DrawerEdgeHost enabled onEdgePan={() => undefined}>
            <Text>内容</Text>
          </DrawerEdgeHost>
        </ContentScrollAnchor>
      </Screen>,
    );
    const screen = byTestID(renderer.container, "settings-screen");
    expect(screen.props.className).toContain("bg-surface-grouped");
    expect(
      renderer.container.queryAll((element) => element.type === "Text")[0]?.props.children,
    ).toBe("内容");
    await act(async () => renderer.unmount());
  });
});
