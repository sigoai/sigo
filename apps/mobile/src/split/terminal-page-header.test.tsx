import type { ReactElement, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, test, vi } from "vitest";

import { terminalPageHeader } from "./terminal-page-header.tsx";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgSubtle: "#777" }),
}));
vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  return {
    EmptyState: "EmptyState",
    Icon: "Icon",
    Menu: ({ children, ...props }: { children: ReactNode } & Record<string, unknown>) =>
      createElement("Menu", props, children),
  };
});

const textOf = (node: { children: readonly unknown[] }): string =>
  node.children
    .map((child) => (typeof child === "string" ? child : textOf(child as { children: unknown[] })))
    .join("");

function renderTitleView(titleView: ReactNode) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(titleView as ReactElement));
  return renderer;
}

test("describes the pinned native Terminal bar laid out above the PTY viewport (decision 0126)", () => {
  const header = terminalPageHeader({ title: "zsh", subtitle: "sigo · laptop" });
  expect(header).toMatchObject({ title: "zsh", contentBehindBar: false });
  expect(header.hidden).toBeUndefined();
  expect(header.right).toBeUndefined();
  expect(terminalPageHeader({ title: "zsh", subtitle: "~", hidden: true }).hidden).toBe(true);

  const renderer = renderTitleView(header.titleView);
  expect(textOf(renderer.container as never)).toBe("zshsigo · laptop");
  expect(renderer.container.queryAll((node) => node.type === "Menu")).toHaveLength(0);
  act(() => renderer.unmount());
});

test("the title stays static beside More (decision 0139)", () => {
  const onPress = vi.fn();
  const header = terminalPageHeader({
    title: "SIGO-13 wrap-up",
    subtitle: "sigo-13 · laptop",
    right: [{ kind: "button", accessibilityLabel: "More", onPress }],
  });
  expect(header.backTitleVisible).toBe(false);
  expect(header.right).toEqual([{ kind: "button", accessibilityLabel: "More", onPress }]);
  const renderer = renderTitleView(header.titleView);
  expect(textOf(renderer.container as never)).toBe("SIGO-13 wrap-upsigo-13 · laptop");
  expect(
    renderer.container.queryAll((node) => node.type === "Menu" || "onPress" in node.props),
  ).toHaveLength(0);
  act(() => renderer.unmount());
});
