import { act, type ReactElement } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { TerminalConnectionBanner } from "./terminal-connection-banner.tsx";

vi.mock("react-native-reanimated", async () => {
  const { createReanimatedMock } = await import("./test/reanimated.ts");
  return createReanimatedMock();
});

vi.mock("react-native", () => ({
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => undefined }),
    isReduceMotionEnabled: async () => true,
  },
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("./platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    statusAttention: "#ATTENTION",
    fg: "#FG",
    fgMuted: "#MUTED",
    fgDisabled: "#DISABLED",
  }),
}));

function render(node: ReactElement): Root {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function byTestID(renderer: Root, testID: string): TestInstance {
  const matches = renderer.container.queryAll((element) => element.props.testID === testID);
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

const LAST_FRAME = new Date(2026, 10, 30, 9, 7, 0).getTime();

describe("TerminalConnectionBanner", () => {
  it("shows the real last frame clock and Reconnect when disconnected", () => {
    const renderer = render(
      <TerminalConnectionBanner
        issue={{ kind: "disconnected" }}
        lastFrameAt={LAST_FRAME}
        onRetry={vi.fn()}
      />,
    );
    expect(textOf(byTestID(renderer, "terminal-connection-banner"))).toContain(
      "Connection lost, reconnecting",
    );
    expect(textOf(byTestID(renderer, "terminal-connection-detail"))).toBe(
      "Showing the last frame from 09:07",
    );
    expect(textOf(byTestID(renderer, "terminal-connection-banner"))).toContain("Reconnect");
  });

  it("explains truthfully when no frame has been received yet", () => {
    const renderer = render(
      <TerminalConnectionBanner issue={{ kind: "disconnected" }} onRetry={vi.fn()} />,
    );
    expect(textOf(byTestID(renderer, "terminal-connection-detail"))).toBe(
      "No terminal frame received yet.",
    );
  });

  it("uses dedicated copy when terminal is unavailable and labels action Back to Projects", () => {
    const onSpaces = vi.fn();
    const onRetry = vi.fn();
    const renderer = render(
      <TerminalConnectionBanner
        issue={{ kind: "unavailable" }}
        lastFrameAt={LAST_FRAME}
        onRetry={onRetry}
        onSpaces={onSpaces}
      />,
    );
    const banner = byTestID(renderer, "terminal-connection-banner");
    expect(textOf(banner)).toContain("Terminal link unavailable");
    expect(textOf(banner)).not.toContain("Connection lost");
    expect(textOf(byTestID(renderer, "terminal-connection-detail"))).toBe(
      "This terminal is no longer available; showing the last frame from 09:07",
    );
    const action = byTestID(renderer, "terminal-connection-banner-button");
    expect(action.props.accessibilityLabel).toBe("Back to Projects");
    act(() => (action.props.onPress as () => void)());
    expect(onSpaces).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("explains initial connection failure honestly when no prior frame exists", () => {
    const renderer = render(
      <TerminalConnectionBanner issue={{ kind: "failed" }} onRetry={vi.fn()} />,
    );
    expect(textOf(byTestID(renderer, "terminal-connection-banner"))).toContain(
      "Could not open terminal",
    );
    expect(textOf(byTestID(renderer, "terminal-connection-detail"))).toBe(
      "Initial connection failed; no previous frame to show.",
    );
    expect(byTestID(renderer, "terminal-connection-banner-button").props.accessibilityLabel).toBe(
      "Reconnect",
    );
  });

  it("allows only one recheck on iPad when unavailable, then hides the button", () => {
    const renderer = render(
      <TerminalConnectionBanner issue={{ kind: "unavailable" }} onRetry={vi.fn()} />,
    );
    expect(byTestID(renderer, "terminal-connection-banner-button").props.accessibilityLabel).toBe(
      "Check again",
    );

    const exhausted = render(
      <TerminalConnectionBanner issue={{ kind: "unavailable" }} retryExhausted onRetry={vi.fn()} />,
    );
    expect(
      exhausted.container.queryAll(
        (element) => element.props.testID === "terminal-connection-banner-button",
      ),
    ).toHaveLength(0);
  });

  it("shows a busy status with no retry action while reconnecting", () => {
    const onRetry = vi.fn();
    const renderer = render(
      <TerminalConnectionBanner
        issue={{ kind: "disconnected" }}
        lastFrameAt={LAST_FRAME}
        reconnecting
        onRetry={onRetry}
      />,
    );
    const banner = byTestID(renderer, "terminal-connection-banner");
    expect(textOf(banner)).toContain("Reconnecting...");
    expect(banner.props.accessibilityState).toMatchObject({ busy: true });
    expect(
      renderer.container.queryAll(
        ({ props }) => props.testID === "terminal-connection-banner-button",
      ),
    ).toHaveLength(0);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("distinguishes transport, local core, remote machine outage, and identity mismatch", () => {
    const transport = render(
      <TerminalConnectionBanner
        issue={{ kind: "disconnected", scope: "transport" }}
        lastFrameAt={LAST_FRAME}
        onRetry={vi.fn()}
      />,
    );
    expect(textOf(byTestID(transport, "terminal-connection-banner"))).toContain(
      "Connection lost, reconnecting",
    );
    expect(textOf(byTestID(transport, "terminal-connection-detail"))).toContain(
      "Connection to the relay or computer was lost; showing the last frame from 09:07",
    );

    const localCore = render(
      <TerminalConnectionBanner
        issue={{ kind: "disconnected", scope: "local_core" }}
        lastFrameAt={LAST_FRAME}
        onRetry={vi.fn()}
      />,
    );
    expect(textOf(byTestID(localCore, "terminal-connection-banner"))).toContain(
      "Local core lost, reconnecting",
    );
    expect(textOf(byTestID(localCore, "terminal-connection-detail"))).toContain(
      "Companion is reconnecting to the local core",
    );

    const localCoreUnreachable = render(
      <TerminalConnectionBanner
        issue={{ kind: "disconnected", scope: "local_core", coreUnreachable: true }}
        lastFrameAt={LAST_FRAME}
        onRetry={vi.fn()}
      />,
    );
    expect(textOf(byTestID(localCoreUnreachable, "terminal-connection-banner"))).toContain(
      "Local core unreachable",
    );

    const machineDown = render(
      <TerminalConnectionBanner
        issue={{ kind: "disconnected", scope: "machine_target", targetName: "alpha" }}
        lastFrameAt={LAST_FRAME}
        onRetry={vi.fn()}
      />,
    );
    expect(textOf(byTestID(machineDown, "terminal-connection-banner"))).toContain(
      "Remote machine disconnected, reconnecting",
    );
    expect(textOf(byTestID(machineDown, "terminal-connection-detail"))).toContain(
      "alpha is temporarily unreachable. This computer and other remote machines are unaffected",
    );

    const onSpaces = vi.fn();
    const mismatch = render(
      <TerminalConnectionBanner
        issue={{
          kind: "disconnected",
          scope: "machine_target",
          targetName: "alpha",
          identityMismatch: true,
        }}
        lastFrameAt={LAST_FRAME}
        onRetry={vi.fn()}
        onSpaces={onSpaces}
      />,
    );
    expect(textOf(byTestID(mismatch, "terminal-connection-banner"))).toContain(
      "Remote machine identity changed",
    );
    expect(byTestID(mismatch, "terminal-connection-banner-button").props.accessibilityLabel).toBe(
      "Back to Projects",
    );
  });
});
