import { act, type ComponentProps, type ReactElement } from "react";
import { View } from "react-native";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { PlatformContext, type MobilePlatform } from "../../../platform/theme/themeState.ts";
import { SummaryCard } from "./SummaryCard.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  StyleSheet: {
    create: <T,>(styles: T) => styles,
    absoluteFill: {},
  },
}));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    surfaceCard: "#1C1C1E",
    statusAttentionRing: "#F2A33A",
    accentDim: "#222",
    fillKey: "#444",
  }),
}));

function render(node: ReactElement, platform: MobilePlatform) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(<PlatformContext value={platform}>{node}</PlatformContext>));
  return renderer;
}

function card(overrides: Partial<ComponentProps<typeof SummaryCard>> = {}) {
  return (
    <SummaryCard
      leading={<View testID="tile" />}
      title={<View testID="title" />}
      status={<View testID="dot" />}
      time="12 分钟"
      request="要继续吗？"
      meta="sigo · Mac"
      onPress={() => {}}
      accessibilityLabel="终端，等你处理"
      testID="row"
      {...overrides}
    />
  );
}

interface TestNode {
  type: unknown;
  props: Record<string, unknown>;
  children: unknown[];
}

function isNode(value: unknown): value is TestNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    "props" in value &&
    "children" in value
  );
}

function hasTestId(node: TestNode | undefined, testID: string): boolean {
  if (!node) return false;
  if (node.props.testID === testID) return true;
  return node.children.some((child) => isNode(child) && hasTestId(child, testID));
}

function textContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textContent).join("");
  if (isNode(value)) return textContent(value.children);
  return "";
}

/** Lists Text strings and placeholder nodes in render order to verify which row holds the status dot, duration, and request text. */
function layout(platform: MobilePlatform, node: ReactElement = card()) {
  const renderer = render(node, platform);
  const lines: string[] = [];
  function walk(element: TestNode) {
    if (element.type === "Text") {
      lines.push(`${String(element.props.className)}:${textContent(element.props.children)}`);
      return;
    }
    if (typeof element.type === "string" && element.props.testID && element.children.length === 0) {
      lines.push(String(element.props.testID));
      return;
    }
    for (const child of element.children) {
      if (typeof child === "string") lines.push(child);
      else if (isNode(child)) walk(child);
    }
  }
  for (const child of renderer.container.children) {
    if (typeof child === "string") lines.push(child);
    else if (isNode(child)) walk(child);
  }
  act(() => renderer.unmount());
  return lines;
}

describe("SummaryCard 按 IOSInbox / AndroidInbox 画板", () => {
  it("iOS：状态点在标题行，时长 label 字号，说明行在标题下", () => {
    expect(layout("ios")).toEqual([
      "tile",
      "title",
      "dot",
      "shrink-0 text-label text-fg-subtle:12 分钟",
      "shrink text-label text-fg-subtle:sigo · Mac",
      "text-body text-fg-request:要继续吗？",
    ]);
  });

  it("Android：状态点在说明行，时长 label 字号", () => {
    expect(layout("android")).toEqual([
      "tile",
      "title",
      "shrink-0 text-label text-fg-subtle:12 分钟",
      "dot",
      "shrink text-label text-fg-subtle:sigo · Mac",
      "text-body text-fg-request:要继续吗？",
    ]);
  });

  it("等你处理：请求带问号、放宽到三行，时长用注意色", () => {
    const renderer = render(card({ attention: true, request: "要继续吗？" }), "ios");
    const request = renderer.container.queryAll(
      (element) => element.type === "Text" && element.props.numberOfLines === 3,
    )[0];
    expect(request?.props.className).toBe("text-callout text-fg");
    const prefix = renderer.container.queryAll(
      (element) => element.type === "Text" && element.props.children === "? ",
    )[0];
    expect(prefix?.props.className).toBe("font-semibold text-status-attention");
    expect(layout("ios", card({ attention: true }))).toContain(
      "shrink-0 text-label font-semibold text-status-attention:12 分钟",
    );
    act(() => renderer.unmount());
  });

  it("disabled 只拦点击，不淡化整张卡；淡化只看 dimmed", () => {
    function styleHasDim(value: unknown): boolean {
      if (Array.isArray(value)) return value.some(styleHasDim);
      if (typeof value !== "object" || value === null) return false;
      return "opacity" in value && value.opacity === 0.55;
    }
    const disabled = render(card({ disabled: true }), "ios");
    const enabled = render(card({ disabled: true, dimmed: true }), "ios");
    const rootStyle = (renderer: ReturnType<typeof render>) => {
      const root = renderer.container.children[0];
      return isNode(root) ? root.props.style : undefined;
    };
    expect(styleHasDim(rootStyle(disabled))).toBe(false);
    expect(styleHasDim(rootStyle(enabled))).toBe(true);
    act(() => disabled.unmount());
    act(() => enabled.unmount());
  });

  it("iPad 侧栏选中底按 8pt 和 14pt 排版，选中态和回复键各自可读", () => {
    const renderer = render(
      card({
        variant: "sidebar",
        selected: true,
        replyKeys: [{ glyph: "1", label: "发送 1", testID: "reply-key-1", onPress: () => {} }],
      }),
      "ios",
    );
    const root = renderer.container.children[0];
    expect(isNode(root) ? root.props.style : undefined).toContainEqual({
      marginHorizontal: 8,
      borderRadius: 14,
      overflow: "visible",
    });
    const row = renderer.container.queryAll((element) => element.props.testID === "row")[0];
    const key = renderer.container.queryAll(
      (element) => element.props.accessibilityLabel === "发送 1",
    )[0];
    expect(row?.props.accessibilityState).toMatchObject({ selected: true });
    expect(key?.props.accessibilityRole).toBe("button");
    expect(row ? hasTestId(row, "reply-key-1") : undefined).toBe(false);
    act(() => renderer.unmount());
  });

  it("没有摘要或时长时只渲染卡片头部", () => {
    expect(layout("ios", card({ request: null, time: "" }))).toEqual([
      "tile",
      "title",
      "dot",
      "shrink text-label text-fg-subtle:sigo · Mac",
    ]);
  });

  it.each([
    ["ios", 44],
    ["android", 48],
  ] as const)("回复键有独立读屏名和触达面（%s）", (platform, minHeight) => {
    const renderer = render(
      card({
        replyKeys: [
          {
            glyph: "1",
            label: "发送 1",
            testID: "reply-key-1",
            busy: true,
            disabled: true,
            onPress: () => {},
          },
          {
            glyph: "esc",
            label: "发送 esc",
            testID: "reply-key-esc",
            wide: true,
            onPress: () => {},
          },
        ],
      }),
      platform,
    );
    const row = renderer.container.queryAll((element) => element.props.testID === "row")[0];
    const key = renderer.container.queryAll((element) => element.props.testID === "reply-key-1")[0];
    const escape = renderer.container.queryAll(
      (element) => element.props.testID === "reply-key-esc",
    )[0];
    expect(row).toBeDefined();
    expect(hasTestId(row, "reply-key-1")).toBe(false);
    expect(key?.props.accessibilityLabel).toBe("发送 1");
    expect(key?.props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(key?.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ flex: 1 }), { minHeight }]),
    );
    expect(escape?.props.accessibilityLabel).toBe("发送 esc");
    expect(escape?.props.style).toContainEqual({ flex: 1.2 });
    act(() => renderer.unmount());
  });
});
