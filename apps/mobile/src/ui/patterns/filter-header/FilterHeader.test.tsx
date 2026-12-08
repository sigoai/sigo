import { act, type ReactNode } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { PlatformContext, type MobilePlatform } from "../../../platform/theme/themeState.ts";
import { FilterHeader } from "./FilterHeader.tsx";
import type { FilterHeaderProps } from "./filterHeaderProps.ts";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
  StyleSheet: { create: <T,>(styles: T) => styles },
}));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fg: "#fff" }),
}));
vi.mock("../../primitives/icon/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../../primitives/glass-backdrop/GlassBackdrop.tsx", () => ({ GlassBackdrop: "Glass" }));
vi.mock("../../primitives/chip/Chip.tsx", () => ({ Chip: "Chip" }));
vi.mock("../top-app-bar/TopAppBar.android.tsx", () => ({ TopAppBar: "TopAppBar" }));
vi.mock("../menu/Menu.tsx", () => ({
  Menu: ({ children }: { children: ReactNode }) => children,
}));

const filter = (value: string): NonNullable<FilterHeaderProps["filter"]> => ({
  label: "按电脑筛选",
  value,
  onSelect: vi.fn(),
  testID: "filter",
  options: [
    { value: "all", label: "全部电脑", testID: "filter-all" },
    { value: "mac", label: "Mac（离线）", triggerLabel: "Mac", testID: "filter-mac" },
  ],
});

function render(props: FilterHeaderProps, platform: MobilePlatform) {
  const renderer = createRoot({ textComponentTypes: ["Text", "Chip"] });
  act(() =>
    renderer.render(
      <PlatformContext value={platform}>
        <FilterHeader {...props} />
      </PlatformContext>,
    ),
  );
  return renderer;
}

function texts(props: FilterHeaderProps, platform: MobilePlatform) {
  const renderer = render(props, platform);
  const found = renderer.container
    .queryAll((element) => element.type === "Text")
    .map((element) => [element.props.children].flat().join(""));
  act(() => renderer.unmount());
  return found;
}

describe("FilterHeader 按平台对齐 IOSInbox / AndroidInbox 画板", () => {
  it("iOS：胶囊显示当前项短名，当前值不在列表里时显示第一项；下面是大标题", () => {
    expect(texts({ title: "Inbox", filter: filter("mac") }, "ios")).toEqual(["Mac", "Inbox"]);
    expect(texts({ title: "Inbox", filter: filter("gone") }, "ios")).toEqual(["全部电脑", "Inbox"]);
    expect(texts({ title: "Inbox" }, "ios")).toEqual(["Inbox"]);
  });

  it("Android：同一份筛选项渲染成 chip，只有当前项带对勾，点按回传值", () => {
    const props = { title: "Inbox", filter: filter("mac") };
    const renderer = render(props, "android");
    const chips = renderer.container.queryAll((element) => element.type === "Chip");
    expect(chips.map((chip) => [chip.props.testID, chip.props.on, chip.props.leftIcon])).toEqual([
      ["filter-all", false, undefined],
      ["filter-mac", true, "checkmark"],
    ]);
    act(() => chips[0]?.props.onPress());
    expect(props.filter.onSelect).toHaveBeenCalledWith("all");
    act(() => renderer.unmount());
  });

  it("Android：不传筛选时只有 top app bar", () => {
    const renderer = render({ title: "Inbox" }, "android");
    expect(renderer.container.queryAll((element) => element.type === "Chip")).toEqual([]);
    expect(
      renderer.container.queryAll((element) => element.type === "TopAppBar")[0]?.props.title,
    ).toBe("Inbox");
    act(() => renderer.unmount());
  });
});
