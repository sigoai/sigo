import { act, type ReactElement } from "react";
import { Text } from "react-native";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { SwipeTabs } from "./patterns/swipe-tabs/SwipeTabs.tsx";
import { LineTabs } from "./primitives/line-tabs/LineTabs.tsx";
import { PillTabs } from "./primitives/pill-tabs/PillTabs.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);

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

describe("LineTabs", () => {
  it("暴露 tablist/tab 语义、选中态，并在点按后回调新值", async () => {
    const onChange = vi.fn();
    const renderer = render(
      <LineTabs
        options={[
          { value: "read", label: "只读" },
          { value: "control", label: "操作" },
        ]}
        value="read"
        onChange={onChange}
        testID="terminal-tabs"
      />,
    );
    const container = renderer.container;

    expect(
      container.queryAll((element) => element.props.accessibilityRole === "tablist"),
    ).toHaveLength(1);
    expect(byTestID(container, "terminal-tabs-read").props.accessibilityState).toEqual({
      selected: true,
    });
    expect(byTestID(container, "terminal-tabs-control").props.accessibilityState).toEqual({
      selected: false,
    });

    act(() => (byTestID(container, "terminal-tabs-control").props.onPress as () => void)());
    expect(onChange).toHaveBeenCalledExactlyOnceWith("control");

    await act(async () => renderer.unmount());
  });
});

describe("PillTabs", () => {
  it("radio 语义、只标记当前档，点按回调新值", async () => {
    const onChange = vi.fn();
    const renderer = render(
      <PillTabs
        options={[
          { value: "line", label: "行" },
          { value: "rect", label: "块" },
        ]}
        value="line"
        onChange={onChange}
        accessibilityRole="radio"
        testID="cursor"
      />,
    );
    const container = renderer.container;

    expect(
      container.queryAll((element) => element.props.accessibilityRole === "radiogroup"),
    ).toHaveLength(1);
    expect(byTestID(container, "cursor-line").props.accessibilityState).toEqual({ checked: true });
    expect(byTestID(container, "cursor-rect").props.accessibilityState).toEqual({ checked: false });

    act(() => (byTestID(container, "cursor-rect").props.onPress as () => void)());
    expect(onChange).toHaveBeenCalledExactlyOnceWith("rect");

    await act(async () => renderer.unmount());
  });
});

describe("SwipeTabs", () => {
  it("LineTabs 头与 pager 身同值；点 tab 只回调、不自行改值", async () => {
    const onChange = vi.fn();
    const renderer = render(
      <SwipeTabs
        tabs={[
          { value: "one", label: "一", render: () => <Text>第一页</Text> },
          { value: "two", label: "二", render: () => <Text>第二页</Text> },
        ]}
        value="one"
        onChange={onChange}
        testID="panel"
      />,
    );
    const container = renderer.container;

    expect(byTestID(container, "panel-one").props.accessibilityState).toEqual({ selected: true });
    expect(byTestID(container, "panel-page-one")).toBeDefined();
    expect(container.queryAll((element) => element.type === "PagerView")).toHaveLength(1);

    act(() => (byTestID(container, "panel-two").props.onPress as () => void)());
    expect(onChange).toHaveBeenCalledExactlyOnceWith("two");

    await act(async () => renderer.unmount());
  });
});
