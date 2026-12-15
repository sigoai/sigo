import { act, type ReactElement } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { Segmented } from "./Segmented.tsx";

vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));

vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fg: "#000", fgMuted: "#555" }),
}));
vi.mock("../icon/Icon.tsx", () => ({ Icon: "Icon" }));

const OPTIONS = [
  { value: "limit", label: "限价" },
  { value: "market", label: "市价" },
] as const;

function render(node: ReactElement): Root {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function byRole(renderer: Root, role: string): TestInstance[] {
  return renderer.container.queryAll((el) => el.props.accessibilityRole === role);
}

function byTestID(renderer: Root, testID: string): TestInstance {
  const matches = renderer.container.queryAll((el) => el.props.testID === testID);
  expect(matches).toHaveLength(1);
  const match = matches[0];
  if (match === undefined) throw new Error(`Missing testID: ${testID}`);
  return match;
}

describe("Segmented", () => {
  it("互斥选值 ⇒ radio 语义：容器 radiogroup，各段 checked 态", () => {
    const renderer = render(<Segmented options={OPTIONS} value="market" onChange={vi.fn()} />);
    expect(byRole(renderer, "radiogroup")).toHaveLength(1);
    expect(byRole(renderer, "radio").map((radio) => radio.props.accessibilityState)).toEqual([
      { checked: false },
      { checked: true },
    ]);
  });

  it("切整块内容时可换 tab 语义：容器 tablist，各段 selected 态", () => {
    const renderer = render(
      <Segmented options={OPTIONS} value="limit" onChange={vi.fn()} accessibilityRole="tab" />,
    );
    expect(byRole(renderer, "tablist")).toHaveLength(1);
    expect(byRole(renderer, "radio")).toHaveLength(0);
    expect(byRole(renderer, "tab").map((tab) => tab.props.accessibilityState)).toEqual([
      { selected: true },
      { selected: false },
    ]);
  });

  it("点段回调该段的值；字符串选项的值即文案", () => {
    const onChange = vi.fn();
    const renderer = render(
      <Segmented options={["1D", "1W"]} value="1D" onChange={onChange} testID="range" />,
    );
    act(() => byTestID(renderer, "range-1W").props.onPress());
    expect(onChange).toHaveBeenCalledWith("1W");
  });

  it("testID 锚点：每段 `${testID}-${value}`，选中段文字另挂 `-checked-`", () => {
    const renderer = render(
      <Segmented options={OPTIONS} value="limit" onChange={vi.fn()} testID="type" />,
    );
    byTestID(renderer, "type-limit");
    byTestID(renderer, "type-market");
    expect(byTestID(renderer, "type-checked-limit").children).toEqual(["限价"]);
    expect(
      renderer.container.queryAll((el) => el.props.testID === "type-checked-market"),
    ).toHaveLength(0);
  });

  it("className 挂在轨道容器上（布局类，如定宽）", () => {
    const renderer = render(
      <Segmented options={OPTIONS} value="limit" onChange={vi.fn()} className="w-40" />,
    );
    const [track] = byRole(renderer, "radiogroup");
    expect(String(track?.props.className)).toContain("w-40");
  });
});

it("renders decorative icons alongside labeled radio buttons with 44pt targets", () => {
  const renderer = render(
    <Segmented
      options={
        [
          { value: "terminal", label: "Terminal", icon: "terminal-outline" },
          { value: "chat", label: "Chat", icon: "chatbubbles-outline" },
        ] as const
      }
      value="chat"
      accessibilityLabel="View"
      onChange={vi.fn()}
    />,
  );
  expect(byRole(renderer, "radiogroup")[0]?.props.accessibilityLabel).toBe("View");
  expect(byRole(renderer, "radio").map((radio) => radio.props.accessibilityLabel)).toEqual([
    "Terminal",
    "Chat",
  ]);
  expect(byRole(renderer, "radio").map((radio) => radio.props.style.minHeight)).toEqual([44, 44]);
  expect(
    renderer.container.queryAll((el) => el.type === "Icon").map((el) => el.props.name),
  ).toEqual(["terminal-outline", "chatbubbles-outline"]);
});
