// Boxed input field: outer box / floating label / slots / size presets. Error copy is handled by the caller's FieldError.
import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { motionDurations } from "../../foundation/motionTokens.ts";
import { Field } from "./Field.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("react-native-reanimated", () => ({
  default: { Text: "AnimatedText" },
  cubicBezier: (...points: number[]) => points,
  Easing: { bezier: () => "bezier" },
}));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgSubtle: "#6b7280", fgMuted: "#9ca3af" }),
}));

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text", "AnimatedText"] });
  act(() => renderer.render(node));
  return renderer;
}

function getBox(container: TestInstance): TestInstance {
  const match = container.queryAll((element) => element.type === "View")[0];
  if (match === undefined) throw new Error("Missing box View");
  return match;
}

function getInput(container: TestInstance): TestInstance {
  const match = container.queryAll((element) => element.type === "TextInput")[0];
  if (match === undefined) throw new Error("Missing input");
  return match;
}

function getLabel(container: TestInstance): TestInstance {
  const match = container.queryAll((element) => element.type === "AnimatedText")[0];
  if (match === undefined) throw new Error("Missing floating label");
  return match;
}

function labelTransform(container: TestInstance): { translateY: number; scale: number } {
  const transform = getLabel(container).props.style.transform as [
    { translateY: number },
    { scale: number },
  ];
  return { translateY: transform[0].translateY, scale: transform[1].scale };
}

describe("Field", () => {
  describe("度量枚举（不开放数值 props）", () => {
    it("md（默认）：高 52 · 圆角 14 · 左右内距 14 · 值 17（iOS headline）", async () => {
      const renderer = render(<Field label="数量" value="1" onChangeText={vi.fn()} />);

      const box = getBox(renderer.container).props.style;
      expect(box.height).toBe(52);
      expect(box.borderRadius).toBe(14);
      expect(box.paddingHorizontal).toBe(14);
      expect(getInput(renderer.container).props.style.fontSize).toBe(17);
      await act(async () => renderer.unmount());
    });

    it("sm：高 46 · 圆角 12 · 内距 13 · 值 15（iOS subheadline）", async () => {
      const renderer = render(<Field label="数量" value="1" onChangeText={vi.fn()} size="sm" />);

      const box = getBox(renderer.container).props.style;
      expect(box.height).toBe(46);
      expect(box.borderRadius).toBe(12);
      expect(box.paddingHorizontal).toBe(13);
      expect(getInput(renderer.container).props.style.fontSize).toBe(15);
      await act(async () => renderer.unmount());
    });

    it("ticket：高 48 · 圆角 12 · 值 17", async () => {
      const renderer = render(
        <Field label="价格" value="1" onChangeText={vi.fn()} size="ticket" />,
      );

      const box = getBox(renderer.container).props.style;
      expect(box.height).toBe(48);
      expect(box.borderRadius).toBe(12);
      expect(getInput(renderer.container).props.style.fontSize).toBe(17);
      await act(async () => renderer.unmount());
    });

    it("auth：高 56 · 圆角 14 · 内距 18 · 值 17", async () => {
      const renderer = render(
        <Field label="布局名" value="a" onChangeText={vi.fn()} size="auth" />,
      );

      const box = getBox(renderer.container).props.style;
      expect(box.height).toBe(56);
      expect(box.borderRadius).toBe(14);
      expect(box.paddingHorizontal).toBe(18);
      expect(getInput(renderer.container).props.style.fontSize).toBe(17);
      await act(async () => renderer.unmount());
    });
  });

  describe("浮动 label 两态", () => {
    it("空且未聚焦：label 居中充当占位（零位移、不缩放）", async () => {
      const renderer = render(<Field label="布局名" value="" onChangeText={vi.fn()} />);

      expect(getLabel(renderer.container).props.children).toBe("布局名");
      expect(labelTransform(renderer.container)).toEqual({ translateY: 0, scale: 1 });
      await act(async () => renderer.unmount());
    });

    it("有值：label 上移并缩小，失焦也不回落", async () => {
      const renderer = render(<Field label="布局名" value="1" onChangeText={vi.fn()} />);

      const { translateY, scale } = labelTransform(renderer.container);
      expect(translateY).toBeLessThan(0);
      expect(scale).toBeCloseTo(12 / 15, 5);
      await act(async () => renderer.unmount());
    });

    it("空值聚焦即上移，失焦回落；用户回调仍透传", async () => {
      const onFocus = vi.fn();
      const onBlur = vi.fn();
      const renderer = render(
        <Field label="布局名" value="" onChangeText={vi.fn()} onFocus={onFocus} onBlur={onBlur} />,
      );

      await act(async () => getInput(renderer.container).props.onFocus());
      expect(labelTransform(renderer.container).translateY).toBeLessThan(0);
      expect(onFocus).toHaveBeenCalledTimes(1);

      await act(async () => getInput(renderer.container).props.onBlur());
      expect(labelTransform(renderer.container)).toEqual({ translateY: 0, scale: 1 });
      expect(onBlur).toHaveBeenCalledTimes(1);
      await act(async () => renderer.unmount());
    });

    it("过渡走 CSS transitions 的 transform，时长取 token，且不改 fontSize", async () => {
      const empty = render(<Field label="布局名" value="" onChangeText={vi.fn()} />);
      const emptyStyle = getLabel(empty.container).props.style;
      await act(async () => empty.unmount());

      const filled = render(<Field label="布局名" value="1" onChangeText={vi.fn()} />);
      const filledStyle = getLabel(filled.container).props.style;
      await act(async () => filled.unmount());

      expect(emptyStyle.transitionProperty).toBe("transform");
      expect(emptyStyle.transitionDuration).toBe(motionDurations.fieldLabel);
      expect(emptyStyle.transitionTimingFunction).toBeDefined();
      expect(filledStyle.fontSize).toBe(emptyStyle.fontSize);
    });
  });

  describe("无障碍名", () => {
    it("默认派生自 label —— 消费点不必把同一句文案写两遍", async () => {
      const renderer = render(<Field label="布局名" value="" onChangeText={vi.fn()} />);

      expect(getInput(renderer.container).props.accessibilityLabel).toBe("布局名");
      await act(async () => renderer.unmount());
    });

    it("可读名 ≠ 可见名时才显式传", async () => {
      const renderer = render(
        <Field label="链接" accessibilityLabel="终端链接" value="" onChangeText={vi.fn()} />,
      );

      expect(getInput(renderer.container).props.accessibilityLabel).toBe("终端链接");
      await act(async () => renderer.unmount());
    });
  });

  describe("槽位", () => {
    it("onClear：有值才出清除键，按下回调", async () => {
      const onClear = vi.fn();
      const empty = render(
        <Field
          label="布局名"
          value=""
          onChangeText={vi.fn()}
          onClear={onClear}
          clearTestID="clear"
        />,
      );
      expect(empty.container.queryAll((element) => element.props.testID === "clear")).toHaveLength(
        0,
      );
      await act(async () => empty.unmount());

      const filled = render(
        <Field
          label="布局名"
          value="abc"
          onChangeText={vi.fn()}
          onClear={onClear}
          clearTestID="clear"
        />,
      );
      const [clear] = filled.container.queryAll((element) => element.props.testID === "clear");
      expect(clear?.props.accessibilityLabel).toBe("Clear");
      await act(async () => clear?.props.onPress());
      expect(onClear).toHaveBeenCalledOnce();
      await act(async () => filled.unmount());
    });

    it("secure：默认遮显，眼睛按钮切换显示 / 隐藏并改 secureTextEntry", async () => {
      const renderer = render(
        <Field label="布局名" secure value="secret" onChangeText={vi.fn()} />,
      );
      expect(getInput(renderer.container).props.secureTextEntry).toBe(true);

      const [toggle] = renderer.container.queryAll(
        (element) => element.props.accessibilityLabel === "Show",
      );
      await act(async () => toggle?.props.onPress());
      expect(getInput(renderer.container).props.secureTextEntry).toBe(false);
      expect(
        renderer.container.queryAll((element) => element.props.accessibilityLabel === "Hide"),
      ).toHaveLength(1);
      await act(async () => renderer.unmount());
    });

    it("键盘行为与数字「完成」条透传", async () => {
      const renderer = render(
        <Field
          label="数量"
          value="1"
          onChangeText={vi.fn()}
          keyboardType="decimal-pad"
          returnKeyType="done"
          maxLength={10}
        />,
      );
      const input = getInput(renderer.container);
      expect(input.props.keyboardType).toBe("decimal-pad");
      expect(input.props.returnKeyType).toBe("done");
      expect(input.props.maxLength).toBe(10);
      expect(input.props.inputAccessoryViewButtonLabel).toBe("Done");
      await act(async () => renderer.unmount());
    });
  });
});
