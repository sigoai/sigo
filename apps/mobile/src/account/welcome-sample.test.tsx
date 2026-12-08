import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { WelcomeSamplePreview } from "./welcome-sample.tsx";

vi.mock("react-native", () => ({
  Text: "Text",
  View: "View",
  StyleSheet: { create: <T,>(styles: T) => styles },
}));
// Only test this component's structure and copy without pulling native UI modules into the test environment.
vi.mock("../ui/index.ts", () => ({ Card: "Card", Divider: "Divider", StatusDot: "StatusDot" }));

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function texts(renderer: ReturnType<typeof render>): string[] {
  return renderer.container
    .queryAll((element) => element.type === "Text")
    .map((element) => [element.props.children].flat().join(""));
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

function textContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textContent).join("");
  if (isNode(value)) return textContent(value.children);
  return "";
}

/**
 * Collects screen-reader-visible text per React Native rules: subtrees with `accessibilityElementsHidden`
 * or `importantForAccessibility="no-hide-descendants"` are skipped.
 */
function screenReaderTexts(renderer: ReturnType<typeof render>): string[] {
  function walk(node: TestNode): string[] {
    if (
      node.props.accessibilityElementsHidden === true ||
      node.props.importantForAccessibility === "no-hide-descendants"
    )
      return [];
    if (node.type === "Text") return [textContent(node.props.children)];
    return node.children.flatMap((child) => (isNode(child) ? walk(child) : []));
  }
  return renderer.container.children.flatMap((child) => (isNode(child) ? walk(child) : []));
}

describe("WelcomeSamplePreview matches IOSStateEmpty", () => {
  it("renders both sample cards matching the design board with an example caption", () => {
    const renderer = render(<WelcomeSamplePreview />);
    expect(texts(renderer)).toEqual([
      "Example · Your agents will appear here after signing in",
      "claude · sigo",
      "Move to done?",
      "MacBook Pro",
      "codex · edgex-web",
      "running tests · 3 min",
      "vps-tokyo",
    ]);
    act(() => renderer.unmount());
  });

  it("hides sample cards from screen readers while keeping the example caption readable", () => {
    const renderer = render(<WelcomeSamplePreview />);
    const card = renderer.container.queryAll(
      (element) => element.props.testID === "welcome-samples",
    )[0];
    expect(card?.props.pad).toBe("none");
    expect(card?.props.radius).toBe("grouped");
    const hidden = renderer.container.queryAll(
      (element) => element.props.accessibilityElementsHidden === true,
    )[0];
    expect(hidden?.props.importantForAccessibility).toBe("no-hide-descendants");
    expect(textContent(hidden)).not.toContain(
      "Example · Your agents will appear here after signing in",
    );
    expect(screenReaderTexts(renderer)).toEqual([
      "Example · Your agents will appear here after signing in",
    ]);
    expect(
      renderer.container.queryAll(
        (element) => element.props.accessibilityRole === "button" || element.props.onPress,
      ),
    ).toHaveLength(0);
    act(() => renderer.unmount());
  });
});
