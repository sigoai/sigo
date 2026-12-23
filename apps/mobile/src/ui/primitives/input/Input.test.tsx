import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { PlatformContext } from "../../../platform/theme/themeState.ts";
import { Input } from "./Input.tsx";

vi.mock("react-native", () => ({ TextInput: "TextInput" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgSubtle: "#6b7280", accent: "#f2f2f2", accentDim: "#333333" }),
}));

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function getInput(container: TestInstance): TestInstance {
  const match = container.queryAll((element) => element.type === "TextInput")[0];
  if (match === undefined) throw new Error("Missing TextInput");
  return match;
}

describe("Input", () => {
  it("placeholder 色单点从主题取，消费点不必各写一次", async () => {
    const renderer = render(<Input accessibilityLabel="布局名" value="" onChangeText={vi.fn()} />);

    expect(getInput(renderer.container).props.placeholderTextColor).toBe("#6b7280");
    await act(async () => renderer.unmount());
  });

  it("无障碍名称原样落到输入本体", async () => {
    const renderer = render(<Input accessibilityLabel="布局名" value="1" onChangeText={vi.fn()} />);

    expect(getInput(renderer.container).props.accessibilityLabel).toBe("布局名");
    await act(async () => renderer.unmount());
  });

  it("其余 TextInput props 全透传（className / inputMode / 受控值与回调）", async () => {
    const onChangeText = vi.fn();
    const renderer = render(
      <Input
        accessibilityLabel="终端链接"
        testID="address"
        value="http://127.0.0.1:8081/"
        onChangeText={onChangeText}
        inputMode="decimal"
        className="text-center font-mono-bold"
      />,
    );

    const input = getInput(renderer.container);
    expect(input.props.testID).toBe("address");
    expect(input.props.value).toBe("http://127.0.0.1:8081/");
    expect(input.props.inputMode).toBe("decimal");
    expect(String(input.props.className)).toBe("text-center font-mono-bold");

    await act(async () => input.props.onChangeText("43"));
    expect(onChangeText).toHaveBeenCalledWith("43");
    await act(async () => renderer.unmount());
  });

  it("数字键盘自动补上中文「完成」条", async () => {
    const renderer = render(
      <Input
        accessibilityLabel="数量"
        value="1"
        onChangeText={vi.fn()}
        keyboardType="decimal-pad"
      />,
    );

    expect(getInput(renderer.container).props.inputAccessoryViewButtonLabel).toBe("Done");
    await act(async () => renderer.unmount());
  });

  it("非数字键盘不出条，行为零变化", async () => {
    const renderer = render(
      <Input accessibilityLabel="终端链接" value="" onChangeText={vi.fn()} />,
    );

    expect(getInput(renderer.container).props.inputAccessoryViewButtonLabel).toBeUndefined();
    await act(async () => renderer.unmount());
  });

  it("tints the iOS caret and selection from the accent color alone", async () => {
    const renderer = render(<Input accessibilityLabel="Name" value="" onChangeText={vi.fn()} />);

    const { props } = getInput(renderer.container);
    expect(props.selectionColor).toBe("#f2f2f2");
    expect(props.cursorColor).toBeUndefined();
    expect(props.selectionHandleColor).toBeUndefined();
    await act(async () => renderer.unmount());
  });

  it("dims only the Android selection highlight so selected text stays readable", async () => {
    const renderer = render(
      <PlatformContext value="android">
        <Input accessibilityLabel="Name" value="" onChangeText={vi.fn()} />
      </PlatformContext>,
    );

    const { props } = getInput(renderer.container);
    expect(props.selectionColor).toBe("#333333");
    expect(props.cursorColor).toBe("#f2f2f2");
    expect(props.selectionHandleColor).toBe("#f2f2f2");
    await act(async () => renderer.unmount());
  });
});
