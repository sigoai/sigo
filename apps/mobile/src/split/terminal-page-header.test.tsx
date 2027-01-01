import type { ReactElement, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, test, vi } from "vitest";

import { terminalPageHeader } from "./terminal-page-header.tsx";

const { platform } = vi.hoisted(() => ({ platform: { OS: "ios" } }));

vi.mock("react-native", () => ({
  Platform: platform,
  Pressable: "Pressable",
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("../platform/theme/themeState.ts", () => ({ useMobilePlatform: () => platform.OS }));
vi.mock("../lending/lending-context.ts", () => ({ useTerminalEntry: () => undefined }));
vi.mock("../ui/index.ts", async () => ({
  AgentMark: "AgentMark",
  EmptyState: "EmptyState",
  PageTitle: (await import("../ui/patterns/page-title/PageTitle.tsx")).PageTitle,
}));

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };

const textOf = (node: { children: readonly unknown[] }): string =>
  node.children
    .map((child) => (typeof child === "string" ? child : textOf(child as { children: unknown[] })))
    .join("");

function renderTitleView(titleView: ReactNode) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(titleView as ReactElement));
  return renderer;
}

test("has who and where at the left, laid out above the terminal (rule T7, decision 0126)", () => {
  const right = [{ kind: "button", accessibilityLabel: "More", onPress: vi.fn() }] as const;
  const header = terminalPageHeader({
    title: "SIGO-13 wrap-up",
    subtitle: "sigo",
    reference,
    program: { key: "claude", name: "Claude Code", agent: true },
    right,
  });
  // The name stands beside the back button, so the system draws no title of its own.
  expect(header).toMatchObject({ title: "", backTitleVisible: false, contentBehindBar: false });
  expect(header.right).toEqual(right);
  expect(header.hidden).toBeUndefined();
  const renderer = renderTitleView(header.leadingView);
  expect(textOf(renderer.container as never)).toBe("SIGO-13 wrap-upsigo");
  expect(renderer.container.queryAll(({ type }) => type === "AgentMark")[0]?.props).toMatchObject({
    agent: "claude",
    size: 28,
  });
  act(() => renderer.unmount());
});

test("a page without a terminal has no mark, and landscape typing hides the bar", () => {
  const header = terminalPageHeader({ title: "zsh", subtitle: "", hidden: true });
  expect(header.hidden).toBe(true);
  expect(header.right).toBeUndefined();
  const renderer = renderTitleView(header.leadingView);
  expect(renderer.container.queryAll(({ type }) => type === "AgentMark")).toHaveLength(0);
  expect(textOf(renderer.container as never)).toBe("zsh");
  act(() => renderer.unmount());
});

test("Android has it as the title, which its bar puts at the left", () => {
  platform.OS = "android";
  const header = terminalPageHeader({ title: "zsh", subtitle: "sigo", reference });
  expect(header.leadingView).toBeUndefined();
  const renderer = renderTitleView(header.titleView);
  expect(textOf(renderer.container as never)).toBe("zshsigo");
  act(() => renderer.unmount());
  platform.OS = "ios";
});
