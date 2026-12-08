import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { androidMetrics } from "../../../platform/theme/shape.generated.ts";
import { PlatformContext, type MobilePlatform } from "../../../platform/theme/themeState.ts";
import { ActionCard } from "../action-card/ActionCard.tsx";
import { ListSectionHeader } from "../list-section-header/ListSectionHeader.tsx";
import { ListItem } from "./ListItem.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 0.5 },
}));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    surfaceCanvas: "#000",
    line: "#333",
    surfaceCardPlain: "#1C1C1E",
    fillPrimary: "#8B93FF",
    fillPrimaryDim: "#222",
  }),
}));
vi.mock("../../primitives/icon/Icon.tsx", () => ({ Icon: "Icon" }));

function render(node: ReactElement, platform: MobilePlatform) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(<PlatformContext value={platform}>{node}</PlatformContext>));
  return renderer;
}

function texts(node: ReactElement, platform: MobilePlatform): string[] {
  const renderer = render(node, platform);
  const found = renderer.container
    .queryAll((element) => element.type === "Text")
    .map((element) => [element.props.children].flat().join(""));
  act(() => renderer.unmount());
  return found;
}

describe("列表件按平台对齐 IOSInbox / AndroidInbox 画板", () => {
  it("ListSectionHeader：iOS 组名与计数分开，Android M3 「组名 · N」", () => {
    expect(texts(<ListSectionHeader label="等你处理" count={2} />, "ios")).toEqual([
      "等你处理",
      "2",
    ]);
    expect(texts(<ListSectionHeader label="等你处理" count={2} />, "android")).toEqual([
      "等你处理 · 2",
    ]);
  });

  it("ListItem：Android 行最小高取 M3 list-item-height token", () => {
    const renderer = render(
      <ListItem testID="row" leading={null}>
        {null}
      </ListItem>,
      "android",
    );
    const row = renderer.container.queryAll((element) => element.props.testID === "row")[0];
    expect([row?.props.style].flat(2)).toContainEqual(
      expect.objectContaining({ minHeight: androidMetrics["list-item-height"] }),
    );
    act(() => renderer.unmount());
  });

  it("ActionCard：图标方块只在 iOS，Android 画板没有", () => {
    const card = (
      <ActionCard
        eyebrow="刚离开 Mac"
        title="接着看 构建"
        action="打开"
        icon="laptop-outline"
        disabled={false}
        onPress={() => {}}
      />
    );
    const count = (platform: MobilePlatform) => {
      const renderer = render(card, platform);
      const icons = renderer.container.queryAll((element) => element.type === "Icon").length;
      act(() => renderer.unmount());
      return icons;
    };
    expect(count("ios")).toBe(1);
    expect(count("android")).toBe(0);
  });
});
