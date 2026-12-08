// Multiline boxed input: label / accessibility label contract, multiline input body, character counter.
import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { TextareaField } from "./TextareaField.tsx";

vi.mock("react-native", () => ({ Text: "Text", TextInput: "TextInput", View: "View" }));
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

function texts(container: TestInstance): string[] {
  return container
    .queryAll((element) => element.type === "Text")
    .map((element) => element.children.join(""));
}

describe("TextareaField", () => {
  it("label 可见且默认充当读屏名；本体是多行 Input，min-h 挂在本体上", async () => {
    const onChangeText = vi.fn();
    const renderer = render(
      <TextareaField label="回复草稿" value="" onChangeText={onChangeText} testID="ta" />,
    );
    const input = getInput(renderer.container);
    expect(texts(renderer.container)).toContain("回复草稿");
    expect(input.props.accessibilityLabel).toBe("回复草稿");
    expect(input.props.multiline).toBe(true);
    expect(input.props.testID).toBe("ta");
    expect(input.props.className).toContain("min-h-28");
    act(() => input.props.onChangeText("hi"));
    expect(onChangeText).toHaveBeenCalledWith("hi");
    await act(async () => renderer.unmount());
  });

  it("读屏名可覆盖；给 maxLength 才有字数计并透传给本体", async () => {
    const renderer = render(
      <TextareaField
        label="说明"
        accessibilityLabel="机器人说明"
        value="abc"
        onChangeText={vi.fn()}
        maxLength={10}
      />,
    );
    const input = getInput(renderer.container);
    expect(input.props.accessibilityLabel).toBe("机器人说明");
    expect(input.props.maxLength).toBe(10);
    expect(texts(renderer.container)).toContain("3 / 10");
    await act(async () => renderer.unmount());

    const plain = render(<TextareaField label="备注" value="abc" onChangeText={vi.fn()} />);
    expect(texts(plain.container).some((text) => text.includes(" / "))).toBe(false);
    await act(async () => plain.unmount());
  });

  it("grouped：label 作页眉、字数计与注释都在，读屏名仍可覆盖", async () => {
    const renderer = render(
      <TextareaField
        variant="grouped"
        label="每次执行"
        accessibilityLabel="机器人每次执行的动作"
        footer="仅读取。"
        value="abc"
        onChangeText={vi.fn()}
        maxLength={2000}
      />,
    );
    expect(texts(renderer.container)).toEqual(["每次执行", "3 / 2000", "仅读取。"]);
    const input = getInput(renderer.container);
    expect(input.props.accessibilityLabel).toBe("机器人每次执行的动作");
    expect(input.props.className).toContain("min-h-[110px]");
    await act(async () => renderer.unmount());
  });
});
