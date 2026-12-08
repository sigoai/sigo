// FormScrollView: shared cross-platform contract; iOS enables native keyboard insets while other platforms rely on the window/shell.
import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HomeTabBottomInsetContext } from "../../patterns/home-tab-bar/homeTabContext.ts";
import { FormScrollView } from "./FormScrollView.tsx";

const { platform } = vi.hoisted(() => ({
  platform: { OS: "ios" },
}));

vi.mock("react-native", () => ({ Platform: platform, ScrollView: "ScrollView", View: "View" }));

function render(node: ReactElement): TestInstance {
  const renderer = createRoot();
  act(() => renderer.render(node));
  const [scrollView] = renderer.container.queryAll((element) => element.type === "ScrollView");
  if (scrollView === undefined) throw new Error("Missing ScrollView");
  return scrollView;
}

beforeEach(() => {
  platform.OS = "ios";
});

describe("FormScrollView", () => {
  it("首页表单末尾按原生安全区补可滚动空间，普通页面不补标签栏留白", () => {
    const normal = render(<FormScrollView />);
    expect(normal.queryAll((node) => node.type === "View")).toHaveLength(0);
    const tab = render(
      <HomeTabBottomInsetContext value={83}>
        <FormScrollView />
      </HomeTabBottomInsetContext>,
    );
    const spacer = tab.queryAll((node) => node.type === "View")[0];
    expect(spacer?.props.style.height).toBe(83);
    expect(spacer?.props.accessible).toBe(false);
  });
  it("iOS：打开 automaticallyAdjustKeyboardInsets，键盘在场时按钮一次点中、滚动即收键盘", () => {
    const scroll = render(<FormScrollView />);
    expect(scroll.props.automaticallyAdjustKeyboardInsets).toBe(true);
    expect(scroll.props.keyboardShouldPersistTaps).toBe("handled");
    expect(scroll.props.keyboardDismissMode).toBe("on-drag");
  });

  it("Android：不传 iOS 专属 prop，其余键盘行为相同", () => {
    platform.OS = "android";
    const scroll = render(<FormScrollView />);
    expect(scroll.props.automaticallyAdjustKeyboardInsets).toBeUndefined();
    expect(scroll.props.keyboardShouldPersistTaps).toBe("handled");
    expect(scroll.props.keyboardDismissMode).toBe("on-drag");
  });

  it("bottomOffset 保留公开契约但不透传给 ScrollView；className / contentContainerClassName 原样传", () => {
    const scroll = render(
      <FormScrollView bottomOffset={64} className="flex-1" contentContainerClassName="p-4 gap-3" />,
    );
    expect(scroll.props.bottomOffset).toBeUndefined();
    expect(scroll.props.className).toBe("flex-1");
    expect(scroll.props.contentContainerClassName).toBe("p-4 gap-3");
  });
});
