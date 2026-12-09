import { act, type ReactElement } from "react";
import { Text } from "react-native";
import { createRoot, type TestInstance } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { nativeSheetFake } from "../test/trueSheetFake.ts";
import { SheetPresenceProvider } from "./infra/sheet-presence/SheetPresenceProvider.tsx";
import { ActionMenu } from "./patterns/action-menu/ActionMenu.tsx";
import { ChoiceSheet } from "./patterns/choice-sheet/ChoiceSheet.tsx";
import { ContextMenu } from "./patterns/context-menu/ContextMenu.tsx";
import { Menu } from "./patterns/menu/Menu.tsx";

vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ height: 800, width: 390 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ surfaceCanvas: "#000000", fillPrimary: "#ffffff", fgSubtle: "#999999" }),
}));

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(<SheetPresenceProvider>{node}</SheetPresenceProvider>));
  return renderer;
}

function byTestID(container: TestInstance, testID: string): TestInstance {
  const match = container.queryAll((element) => element.props.testID === testID)[0];
  if (match === undefined) throw new Error(`Missing ${testID}`);
  return match;
}

const flush = () => act(async () => Promise.resolve());

beforeEach(() => {
  nativeSheetFake.autoSettle = true;
});

describe("ChoiceSheet", () => {
  it("单选语义：只标记当前档；点选回调但不自行关闭", async () => {
    const onSelect = vi.fn();
    const renderer = render(
      <ChoiceSheet
        title="主题"
        testID="theme"
        options={[
          { value: "dark", label: "深色" },
          { value: "light", label: "浅色" },
        ]}
        value="dark"
        onSelect={onSelect}
      />,
    );
    const container = renderer.container;

    expect(byTestID(container, "theme-sheet").props.accessibilityRole).toBe("radiogroup");
    expect(byTestID(container, "theme-dark").props.accessibilityState).toEqual({ selected: true });
    expect(byTestID(container, "theme-light").props.accessibilityState).toEqual({
      selected: false,
    });

    act(() => (byTestID(container, "theme-light").props.onPress as () => void)());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("light");

    await act(async () => renderer.unmount());
  });

  it("不传 value 即动作列表：行是 menuitem，破坏性行用 destructive 色", async () => {
    const renderer = render(
      <ChoiceSheet
        title="终端"
        testID="actions"
        options={[
          { value: "rename", label: "重命名" },
          { value: "delete", label: "删除", tone: "destructive" },
        ]}
        onSelect={() => undefined}
      />,
    );
    const container = renderer.container;

    expect(byTestID(container, "actions-sheet").props.accessibilityRole).toBe("menu");
    expect(byTestID(container, "actions-rename").props.accessibilityRole).toBe("menuitem");
    expect(byTestID(container, "actions-delete").props.accessibilityState).toBeUndefined();
    const labels = container.queryAll((element) => element.type === "Text");
    expect(labels.find((text) => text.props.children === "删除")?.props.className).toContain(
      "text-danger",
    );

    await act(async () => renderer.unmount());
  });
});

describe("Menu / ActionMenu / ContextMenu（Android 退化）", () => {
  it("Menu：触发件开 sheet，选档后原生关闭完成才回调新值", async () => {
    const onSelect = vi.fn();
    const renderer = render(
      <Menu
        title="每页行数"
        testID="rows"
        options={[
          { value: "40", label: "40 行" },
          { value: "80", label: "80 行" },
        ]}
        value="40"
        onSelect={onSelect}
      >
        <Text>40 行</Text>
      </Menu>,
    );
    const container = renderer.container;

    act(() => (byTestID(container, "rows").props.onPress as () => void)());
    await flush();
    await flush();
    expect(nativeSheetFake.sheet("rows-native-sheet").presentCalls).toBe(1);

    act(() => (byTestID(container, "rows-80").props.onPress as () => void)());
    await flush();
    await flush();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("80");

    await act(async () => renderer.unmount());
  });

  it("ActionMenu：动作列表确认后才执行动作", async () => {
    const onAction = vi.fn();
    const renderer = render(
      <ActionMenu
        title="终端操作"
        testID="terminal-actions"
        actions={[
          { key: "copy", label: "复制输出" },
          { key: "clear", label: "清空历史", tone: "destructive" },
        ]}
        onAction={onAction}
      >
        <Text>更多</Text>
      </ActionMenu>,
    );
    const container = renderer.container;

    act(() => (byTestID(container, "terminal-actions").props.onPress as () => void)());
    await flush();
    await flush();
    act(() => (byTestID(container, "terminal-actions-clear").props.onPress as () => void)());
    await flush();
    await flush();
    expect(onAction).toHaveBeenCalledExactlyOnceWith("clear");

    await act(async () => renderer.unmount());
  });

  it("ContextMenu：长按开动作列表，短按仍走 onPress", async () => {
    const onAction = vi.fn();
    const onPress = vi.fn();
    const renderer = render(
      <ContextMenu
        title="设备"
        testID="device-row"
        actions={[{ key: "revoke", label: "撤销设备", tone: "destructive" }]}
        onAction={onAction}
        onPress={onPress}
      >
        <Text>此设备</Text>
      </ContextMenu>,
    );
    const container = renderer.container;

    act(() => (byTestID(container, "device-row").props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);

    act(() => (byTestID(container, "device-row").props.onLongPress as () => void)());
    await flush();
    await flush();
    act(() => (byTestID(container, "device-row-revoke").props.onPress as () => void)());
    await flush();
    await flush();
    expect(onAction).toHaveBeenCalledExactlyOnceWith("revoke");

    await act(async () => renderer.unmount());
  });
});
