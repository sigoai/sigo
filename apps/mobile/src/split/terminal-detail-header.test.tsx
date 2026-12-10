import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, test, vi } from "vitest";

import { TerminalDetailHeader } from "./terminal-detail-header.tsx";

vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ surfaceTerminal: "#000", fgSubtle: "#777" }),
}));
vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  return {
    EmptyState: "EmptyState",
    GlassIconButton: "GlassIconButton",
    Icon: "Icon",
    IconButton: "IconButton",
    Menu: ({ children, ...props }: { children: ReactNode } & Record<string, unknown>) =>
      createElement("Menu", props, children),
    supportsLiquidGlass: () => false,
  };
});

const textOf = (node: { children: readonly unknown[] }): string =>
  node.children
    .map((child) => (typeof child === "string" ? child : textOf(child as { children: unknown[] })))
    .join("");

test("the title of an agent terminal with Chat names the current view and switches it (decision 0095)", () => {
  const onSelect = vi.fn();
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() =>
    renderer.render(
      <TerminalDetailHeader
        layout="phone"
        title="SIGO-13 wrap-up"
        subtitle="sigo-13 · laptop"
        view={{ current: "chat", onSelect }}
      />,
    ),
  );
  const menu = renderer.container.queryAll((node) => node.type === "Menu")[0];
  expect(menu?.props.value).toBe("chat");
  expect(menu?.props.options.map((option: { label: string }) => option.label)).toEqual([
    "Terminal",
    "Chat",
  ]);
  expect(textOf(menu as never)).toContain("Chat · sigo-13 · laptop");
  act(() => menu?.props.onSelect("terminal"));
  expect(onSelect).toHaveBeenCalledWith("terminal");

  act(() => renderer.render(<TerminalDetailHeader layout="phone" title="zsh" subtitle="~" />));
  expect(renderer.container.queryAll((node) => node.type === "Menu")).toHaveLength(0);
});
