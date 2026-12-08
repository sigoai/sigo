import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { FieldError } from "./FieldError.tsx";

vi.mock("react-native", () => ({ Text: "Text" }));

function errorText(node: ReactElement): TestInstance {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  const matches = renderer.container.queryAll((el) => el.type === "Text");
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

describe("FieldError", () => {
  it("渲染错误句并透传 testID", () => {
    const text = errorText(<FieldError testID="amount-error">余额不足</FieldError>);
    expect(text.children).toEqual(["余额不足"]);
    expect(text.props.testID).toBe("amount-error");
  });

  it("出现即被读屏播报：alert 角色 + polite live region", () => {
    const text = errorText(<FieldError>布局名不能为空。</FieldError>);
    expect(text.props.accessibilityRole).toBe("alert");
    expect(text.props.accessibilityLiveRegion).toBe("polite");
  });

  it("同一句错误在三档字号与居中下照常渲染并播报", () => {
    for (const size of ["sm", "md", "lg"] as const) {
      const text = errorText(
        <FieldError size={size} centered>
          终端链接无效
        </FieldError>,
      );
      expect(text.children).toEqual(["终端链接无效"]);
      expect(text.props.accessibilityRole).toBe("alert");
      expect(String(text.props.className)).toContain("text-danger");
    }
  });
});
