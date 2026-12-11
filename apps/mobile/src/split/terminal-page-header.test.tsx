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

test("describes the pinned native Terminal bar laid out above the PTY viewport (decision 0125)", () => {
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

test("the title view of an agent terminal with Chat names the current view and switches it (decision 0095)", () => {
  const onSelect = vi.fn();
  const header = terminalPageHeader({
    title: "SIGO-13 wrap-up",
    subtitle: "sigo-13 · laptop",
    view: { current: "chat", onSelect },
  });
  const renderer = renderTitleView(header.titleView);
  const menu = renderer.container.queryAll((node) => node.type === "Menu")[0];
  expect(menu?.props.value).toBe("chat");
  expect(menu?.props.options.map((option: { label: string }) => option.label)).toEqual([
    "Terminal",
    "Chat",
  ]);
  expect(textOf(menu as never)).toContain("Chat · sigo-13 · laptop");
  act(() => menu?.props.onSelect("terminal"));
  expect(onSelect).toHaveBeenCalledWith("terminal");
  act(() => renderer.unmount());
});
