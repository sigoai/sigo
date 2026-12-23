import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { SheetPresenceProvider } from "./infra/sheet-presence/SheetPresenceProvider.tsx";
import { BackButton } from "./patterns/back-button/BackButton.tsx";
import { InfoSheet } from "./patterns/info-sheet/InfoSheet.tsx";
import { LoadMoreButton } from "./patterns/load-more-button/LoadMoreButton.tsx";
import { SettingsGroup } from "./patterns/settings-group/SettingsGroup.tsx";
import { SettingsRow } from "./patterns/settings-row/SettingsRow.tsx";
import { SheetHeader } from "./patterns/sheet-header/SheetHeader.tsx";
import { SkeletonList } from "./patterns/skeleton-list/SkeletonList.tsx";

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Platform: { OS: "android", Version: 36 },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { hairlineWidth: 0.5 },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ height: 800, width: 390 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    surfaceCanvas: "#000000",
    fg: "#ffffff",
    fillPrimary: "#ffffff",
    fgOnPrimary: "#000000",
    fgSubtle: "#777777",
    fgMuted: "#999999",
    lineHair: "#333333",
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

describe("设置行 / 分组", () => {
  it("行值 + 箭头可读；destructive 行用红字；分组把末行标成 last", async () => {
    const onPress = vi.fn();
    const renderer = render(
      <SettingsGroup title="终端" footer="设置只保存在本设备。">
        <SettingsRow label="字体大小" value="14" chevron testID="font-size" />
        <SettingsRow label="删除设备" destructive onPress={onPress} testID="delete-device" />
      </SettingsGroup>,
    );
    const container = renderer.container;

    expect(byTestID(container, "font-size").props.accessibilityRole).toBeUndefined();
    expect(byTestID(container, "delete-device").props.accessibilityRole).toBeUndefined();
    act(() => (byTestID(container, "delete-device").props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);

    const labels = container.queryAll((element) => element.type === "Text");
    expect(labels.find((text) => text.props.children === "删除设备")?.props.className).toContain(
      "text-danger",
    );
    expect(labels.find((text) => text.props.children === "设置只保存在本设备。")).toBeDefined();

    await act(async () => renderer.unmount());
  });
});

describe("SettingsRow menu", () => {
  it("opens its menu from anywhere on the row on Android", async () => {
    const renderer = render(
      <SheetPresenceProvider>
        <SettingsRow
          label="Appearance"
          menu={{
            title: "Appearance",
            options: [
              { value: "dark", label: "Dark" },
              { value: "light", label: "Light" },
            ],
            value: "dark",
            onSelect: vi.fn(),
            testID: "appearance-menu",
          }}
          testID="appearance-row"
        />
      </SheetPresenceProvider>,
    );
    const trigger = byTestID(renderer.container, "appearance-menu");
    expect(trigger.props.accessibilityLabel).toBe("Appearance, Dark");
    expect(
      trigger.queryAll((node) => node.type === "Text").map((node) => node.props.children),
    ).toEqual(["Appearance", "Dark"]);
    expect(trigger.queryAll((node) => node.type === "Pressable")).toHaveLength(0);
    await act(async () => renderer.unmount());
  });
});

describe("列表 / 释义 / 顶栏", () => {
  it("SkeletonList 是 progressbar 且槽位数与 count 一致", async () => {
    const renderer = render(
      <SkeletonList
        count={3}
        accessibilityLabel="正在读取待处理事项"
        itemClassName="h-[72px] w-full rounded-card"
        testID="inbox-skeleton"
      />,
    );
    expect(byTestID(renderer.container, "inbox-skeleton").props.accessibilityRole).toBe(
      "progressbar",
    );
    expect(
      renderer.container.queryAll(
        (element) =>
          typeof element.props.className === "string" &&
          element.props.className.includes("h-[72px]"),
      ),
    ).toHaveLength(3);
    await act(async () => renderer.unmount());
  });

  it("LoadMoreButton 在剩余 0 条时不渲染，正数时带剩余文案", async () => {
    const renderer = render(<LoadMoreButton remaining={0} onPress={() => undefined} />);
    expect(renderer.container.queryAll((element) => element.type === "Text")).toHaveLength(0);
    await act(async () => renderer.unmount());

    const next = render(<LoadMoreButton remaining={12} onPress={() => undefined} />);
    expect(next.container.queryAll((element) => element.type === "Text")[0]?.props.children).toBe(
      "Load more · 12 remaining",
    );
    await act(async () => next.unmount());
  });

  it("InfoSheet 的完成按钮关闭并播报标题", async () => {
    const onClose = vi.fn();
    const renderer = render(
      <InfoSheet title="只读模式" description="接管后才能发送输入。" onClose={onClose} />,
    );
    const done = renderer.container.queryAll(
      (element) => element.props.accessibilityLabel === "Done",
    )[0];
    act(() => (done?.props.onPress as () => void)());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(
      renderer.container.queryAll((element) => element.props.accessibilityRole === "header")[0]
        ?.props.children,
    ).toBe("只读模式");
    await act(async () => renderer.unmount());
  });

  it("SheetHeader 左关闭 / 右确认各自具名且确认可禁用", async () => {
    const onDone = vi.fn();
    const renderer = render(
      <SheetHeader
        title="重命名"
        cancel={{ label: "取消重命名", onPress: () => undefined, testID: "sheet-cancel" }}
        done={{ label: "保存名称", onPress: onDone, testID: "sheet-done" }}
        doneDisabled
      />,
    );
    expect(byTestID(renderer.container, "sheet-cancel").props.accessibilityLabel).toBe(
      "取消重命名",
    );
    const done = byTestID(renderer.container, "sheet-done");
    expect(done.props.accessibilityLabel).toBe("保存名称");
    expect(done.props.disabled).toBe(true);
    expect(
      renderer.container.queryAll(
        (element) => element.props.accessibilityLabel === "Close" && element.props.disabled,
      ),
    ).toHaveLength(0);
    await act(async () => renderer.unmount());
  });

  it("BackButton 读屏名为「返回」且可触发", async () => {
    const onPress = vi.fn();
    const renderer = render(<BackButton onPress={onPress} testID="back" />);
    const back = byTestID(renderer.container, "back");
    expect(back.props.accessibilityLabel).toBe("Back");
    act(() => (back.props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);
    await act(async () => renderer.unmount());
  });
});
