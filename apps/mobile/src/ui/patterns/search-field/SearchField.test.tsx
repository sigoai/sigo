// SearchField: persistent leading search icon, clear button shown only when non-empty, accessibility label from placeholder.
import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { SearchField } from "./SearchField.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgSubtle: "#6b7280" }),
}));

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function getInput(container: TestInstance): TestInstance {
  const match = container.queryAll((element) => element.type === "TextInput")[0];
  if (match === undefined) throw new Error("Missing input");
  return match;
}

function queryIcons(container: TestInstance, name: string): ReadonlyArray<TestInstance> {
  return container.queryAll(
    (element) => element.type === "Ionicons" && element.props.name === name,
  );
}

function queryClear(container: TestInstance): TestInstance | undefined {
  return container.queryAll((element) => element.props.testID === "search-clear")[0];
}

describe("SearchField", () => {
  it("左放大镜常驻：空态与有值态都在", async () => {
    const empty = render(<SearchField placeholder="搜索终端" value="" onChangeText={vi.fn()} />);
    expect(queryIcons(empty.container, "search")).toHaveLength(1);
    await act(async () => empty.unmount());

    const filled = render(<SearchField placeholder="搜索终端" value="t7" onChangeText={vi.fn()} />);
    expect(queryIcons(filled.container, "search")).toHaveLength(1);
    await act(async () => filled.unmount());
  });

  it("清除键只在有值时出现，按下即回到空态", async () => {
    const onChangeText = vi.fn();
    const empty = render(
      <SearchField
        placeholder="搜索"
        value=""
        onChangeText={onChangeText}
        clearTestID="search-clear"
      />,
    );
    expect(queryClear(empty.container)).toBeUndefined();
    await act(async () => empty.unmount());

    const filled = render(
      <SearchField
        placeholder="搜索"
        value="t7"
        onChangeText={onChangeText}
        clearTestID="search-clear"
      />,
    );
    const clear = queryClear(filled.container);
    if (clear === undefined) throw new Error("Missing clear control");
    expect(clear.props.accessibilityLabel).toBe("Clear search");
    await act(async () => clear.props.onPress());
    expect(onChangeText).toHaveBeenCalledWith("");
    await act(async () => filled.unmount());
  });

  it("形态：填充底 + 44 胶囊，gap 与内距恒定（清除键出现不横向跳）", async () => {
    const empty = render(
      <SearchField placeholder="搜索" value="" onChangeText={vi.fn()} className="flex-1" />,
    );
    const emptyView = empty.container.queryAll((element) => element.type === "View")[0];
    const emptyBox = String(emptyView?.props.className);
    await act(async () => empty.unmount());

    const filled = render(
      <SearchField placeholder="搜索" value="B" onChangeText={vi.fn()} className="flex-1" />,
    );
    const filledBox = String(
      filled.container.queryAll((element) => element.type === "View")[0]?.props.className,
    );
    await act(async () => filled.unmount());

    expect(emptyBox).toContain("bg-fill-regular");
    expect(emptyView?.props.style).toEqual({ height: 44, borderRadius: 22 });
    expect(emptyBox).toContain("flex-1");
    expect(filledBox).toBe(emptyBox);
  });

  it("读屏念得出：role=search + 可访问名取 placeholder", async () => {
    const renderer = render(
      <SearchField placeholder="搜索终端" testID="search-input" value="" onChangeText={vi.fn()} />,
    );

    const input = getInput(renderer.container);
    expect(input.props.accessibilityRole).toBe("search");
    expect(input.props.accessibilityLabel).toBe("搜索终端");
    expect(input.props.placeholder).toBe("搜索终端");
    expect(input.props.testID).toBe("search-input");
    expect(input.props.placeholderTextColor).toBe("#6b7280");
    await act(async () => renderer.unmount());
  });

  it("键盘行为原样透传；autoCorrect 恒 false、autoCapitalize 默认 none", async () => {
    const onSubmitEditing = vi.fn();
    const renderer = render(
      <SearchField
        placeholder="搜索"
        value=""
        onChangeText={vi.fn()}
        autoCapitalize="characters"
        returnKeyType="done"
        onSubmitEditing={onSubmitEditing}
      />,
    );

    const input = getInput(renderer.container);
    expect(input.props.autoCapitalize).toBe("characters");
    expect(input.props.returnKeyType).toBe("done");
    expect(input.props.autoCorrect).toBe(false);
    await act(async () => input.props.onSubmitEditing());
    expect(onSubmitEditing).toHaveBeenCalledTimes(1);
    await act(async () => renderer.unmount());
  });
});
