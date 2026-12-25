import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  useColorScheme: () => "light",
  View: "View",
}));

vi.mock("expo-apple-authentication", () => ({
  AppleAuthenticationButton: "AppleAuthenticationButton",
  AppleAuthenticationButtonType: { SIGN_IN: 0 },
  AppleAuthenticationButtonStyle: { BLACK: 0, WHITE: 1 },
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ surfaceCanvas: "#F2F2F7" }),
}));

vi.mock("./service-choice.ts", () => ({
  isOfficial: (service: URL) => service.origin === "https://api.sigo.sh",
}));

vi.mock("./service-switch.tsx", () => ({
  ServiceSwitch: "ServiceSwitch",
}));

// Keep WelcomeSamplePreview real so the welcome screen's accessibility tree is tested end-to-end.
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  Card: "Card",
  Divider: "Divider",
  FormScrollView: "FormScrollView",
  Icon: "Icon",
  RAD: { banner: 18 },
  StatusDot: "StatusDot",
}));

import { WelcomeScreen } from "./welcome-screen.tsx";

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

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text", "Button", "Callout"] });
  act(() => renderer.render(node));
  return renderer;
}

function allTexts(renderer: ReturnType<typeof render>): string[] {
  return renderer.container
    .queryAll((element) => element.type === "Text")
    .map((element) => [element.props.children].flat().join(""));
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
    ) {
      return [];
    }
    if (node.type === "Text" || node.type === "Button" || node.type === "Callout") {
      const content = textContent(node.props.children);
      return content === "" ? [] : [content];
    }
    return node.children.flatMap((child) => (isNode(child) ? walk(child) : []));
  }
  return renderer.container.children.flatMap((child) => (isNode(child) ? walk(child) : []));
}

function containsTestID(node: TestNode, testID: string): boolean {
  if (node.props.testID === testID) return true;
  return node.children.some((child) => isNode(child) && containsTestID(child, testID));
}

const SERVICE = new URL("https://api.sigo.sh");

describe("WelcomeScreen matches IOSStateEmpty", () => {
  it("exposes the example caption to screen readers while hiding the sample card", () => {
    const renderer = render(
      <WelcomeScreen
        service={SERVICE}
        providers={["apple", "github", "google"]}
        signingIn={undefined}
        signInFailed={false}
        accountDeleted={false}
        onSignIn={vi.fn()}
        onChangeService={vi.fn()}
        onScan={vi.fn()}
      />,
    );

    const caption = "Example · Your agents will appear here after signing in";
    expect(allTexts(renderer)).toContain(caption);
    expect(allTexts(renderer)).toContain("claude · sigo");
    expect(allTexts(renderer)).toContain("codex · edgex-web");

    const hiddenNodes = renderer.container.queryAll(
      (element) =>
        element.props.accessibilityElementsHidden === true &&
        element.props.importantForAccessibility === "no-hide-descendants",
    );
    const hiddenSampleWrapper = hiddenNodes.find(
      (node) => isNode(node) && containsTestID(node, "welcome-samples"),
    );
    expect(hiddenSampleWrapper).toBeDefined();

    const accessibleTexts = screenReaderTexts(renderer);
    expect(accessibleTexts).toContain(caption);
    expect(accessibleTexts).toContain("Away from your computer,\nkeep working");
    expect(accessibleTexts).toContain("See which agent needs you and reply in its real terminal.");
    expect(accessibleTexts).not.toContain("claude · sigo");
    expect(accessibleTexts).not.toContain("Move to done?");
    expect(accessibleTexts).not.toContain("MacBook Pro");
    expect(accessibleTexts).not.toContain("codex · edgex-web");
    expect(accessibleTexts).not.toContain("running tests · 3 min");
    expect(accessibleTexts).not.toContain("vps-tokyo");

    act(() => renderer.unmount());
  });

  it("triggers sign-in and QR scan actions and shows failure callouts", () => {
    const onSignIn = vi.fn();
    const onScan = vi.fn();
    const renderer = render(
      <WelcomeScreen
        service={SERVICE}
        providers={["apple", "github"]}
        signingIn={undefined}
        signInFailed
        accountDeleted={false}
        onSignIn={onSignIn}
        onChangeService={vi.fn()}
        onScan={onScan}
      />,
    );

    const appleButton = renderer.container.queryAll(
      (element) => element.type === "AppleAuthenticationButton",
    )[0];
    expect(appleButton).toBeDefined();
    const pressApple = appleButton?.props.onPress;
    expect(typeof pressApple).toBe("function");
    act(() => {
      if (typeof pressApple === "function") pressApple();
    });
    expect(onSignIn).toHaveBeenCalledWith("apple");

    const scanButton = renderer.container.queryAll(
      (element) => element.props.testID === "scan-computer-code",
    )[0];
    const pressScan = scanButton?.props.onPress;
    expect(typeof pressScan).toBe("function");
    act(() => {
      if (typeof pressScan === "function") pressScan();
    });
    expect(onScan).toHaveBeenCalledTimes(1);

    const failedCallout = renderer.container.queryAll(
      (element) => element.props.testID === "sign-in-failed",
    )[0];
    expect(textContent(failedCallout?.props.children)).toBe(
      "Sign-in did not complete. Please try again.",
    );

    act(() => renderer.unmount());
  });

  it("offers the QR code instead of browser sign-in on a server that is not official", () => {
    const renderer = render(
      <WelcomeScreen
        service={new URL("https://sigo.internal.example")}
        providers={["github", "google"]}
        signingIn={undefined}
        signInFailed={false}
        accountDeleted={false}
        onSignIn={vi.fn()}
        onChangeService={vi.fn()}
        onScan={vi.fn()}
      />,
    );
    const texts = screenReaderTexts(renderer);
    expect(texts).not.toContain("GitHub");
    expect(texts).not.toContain("Google");
    expect(texts).toContain("Scan the QR code on your computer");
    expect(texts).toContain(
      'To sign in to this server, open "Add phone" on a signed-in computer and scan its QR code.',
    );
    act(() => renderer.unmount());
  });
});
