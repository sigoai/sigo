import { act, type ComponentProps } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { agoWords, TerminalConnectionBanner } from "./terminal-connection-banner.tsx";

vi.mock("./ui/index.ts", () => import("./test/terminal-parts.tsx"));

const LAST_FRAME = new Date(2026, 10, 30, 9, 7, 0).getTime();
const MINUTE = 60_000;

function render(props: Omit<ComponentProps<typeof TerminalConnectionBanner>, "now">): Root {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() =>
    renderer.render(<TerminalConnectionBanner now={LAST_FRAME + 12 * MINUTE} {...props} />),
  );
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

describe("TerminalConnectionBanner", () => {
  it("shows the real last frame clock and Retry after reconnecting fails", () => {
    const renderer = render({
      issue: { kind: "disconnected" },
      lastFrameAt: LAST_FRAME,
      onRetry: vi.fn(),
    });
    expect(textOf(byTestID(renderer, "terminal-connection-banner"))).toContain(
      "Could not reconnect",
    );
    expect(textOf(byTestID(renderer, "terminal-connection-banner-text"))).toBe(
      "Showing the last frame from 09:07",
    );
    expect(textOf(byTestID(renderer, "terminal-connection-banner"))).toContain("Retry");
  });

  it("explains truthfully when no frame has been received yet", () => {
    const renderer = render({ issue: { kind: "disconnected" }, onRetry: vi.fn() });
    expect(textOf(byTestID(renderer, "terminal-connection-banner-text"))).toBe(
      "No terminal frame received yet.",
    );
  });

  it("uses dedicated copy when terminal is unavailable and labels action Back to Terminals", () => {
    const onSpaces = vi.fn();
    const onRetry = vi.fn();
    const renderer = render({
      issue: { kind: "unavailable" },
      lastFrameAt: LAST_FRAME,
      onRetry,
      onSpaces,
    });
    const banner = byTestID(renderer, "terminal-connection-banner");
    expect(textOf(banner)).toContain("Terminal link unavailable");
    expect(textOf(banner)).not.toContain("Connection lost");
    expect(textOf(byTestID(renderer, "terminal-connection-banner-text"))).toBe(
      "This terminal is no longer available; showing the last frame from 09:07",
    );
    const action = byTestID(renderer, "terminal-connection-banner-button");
    expect(textOf(action)).toBe("Back to Terminals");
    act(() => (action.props.onPress as () => void)());
    expect(onSpaces).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("explains initial connection failure honestly when no prior frame exists", () => {
    const renderer = render({ issue: { kind: "failed" }, onRetry: vi.fn() });
    expect(textOf(byTestID(renderer, "terminal-connection-banner"))).toContain(
      "Could not open terminal",
    );
    expect(textOf(byTestID(renderer, "terminal-connection-banner-text"))).toBe(
      "Initial connection failed; no previous frame to show.",
    );
    expect(textOf(byTestID(renderer, "terminal-connection-banner-button"))).toBe("Retry");
  });

  it("allows only one recheck on iPad when unavailable, then hides the button", () => {
    const renderer = render({ issue: { kind: "unavailable" }, onRetry: vi.fn() });
    expect(textOf(byTestID(renderer, "terminal-connection-banner-button"))).toBe("Check again");

    const exhausted = render({
      issue: { kind: "unavailable" },
      retryExhausted: true,
      onRetry: vi.fn(),
    });
    expect(
      exhausted.container.queryAll(
        (element) => element.props.testID === "terminal-connection-banner-button",
      ),
    ).toHaveLength(0);
  });

  it("shows a busy status with no retry action while reconnecting", () => {
    const onRetry = vi.fn();
    const renderer = render({
      issue: { kind: "disconnected" },
      lastFrameAt: LAST_FRAME,
      reconnecting: true,
      computer: "MacBook Pro",
      onRetry,
    });
    const banner = byTestID(renderer, "terminal-connection-banner");
    expect(textOf(banner)).toBe(
      "Connecting to MacBook Pro…This is how it looked 12 minutes ago. Your message stays here.",
    );
    expect(banner.props.accessibilityState).toMatchObject({ busy: true });
    expect(
      renderer.container.queryAll(
        ({ props }) => props.testID === "terminal-connection-banner-button",
      ),
    ).toHaveLength(0);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("says what this device knows by itself before what the connection says", () => {
    const issue = { kind: "disconnected" } as const;
    const seen = { issue, lastFrameAt: LAST_FRAME, computer: "MacBook Pro", onRetry: vi.fn() };
    const offline = render({ ...seen, reconnecting: true, reach: "computer-offline" });
    expect(textOf(offline.container)).toBe(
      "MacBook Pro is offlineIts agents keep running. This is how it looked 12 minutes ago.",
    );
    const noInternet = render({ ...seen, reach: "no-internet", agent: "Claude Code" });
    expect(textOf(noInternet.container)).toBe(
      "No internet connectionThis is from 12 minutes ago. Claude Code keeps running, and your message stays here.",
    );
    // A terminal that is gone does not come back with the connection.
    const gone = render({ ...seen, issue: { kind: "unavailable" }, reach: "no-internet" });
    expect(textOf(gone.container)).toContain("Terminal link unavailable");
  });

  it("says how long ago it was in words", () => {
    const ago = (ms: number) => agoWords(LAST_FRAME, LAST_FRAME + ms);
    expect([0, 1, 59, 60, 25 * 60, 72 * 60].map((minutes) => ago(minutes * MINUTE))).toEqual([
      "a moment ago",
      "1 minute ago",
      "59 minutes ago",
      "1 hour ago",
      "1 day ago",
      "3 days ago",
    ]);
  });

  it("distinguishes transport, local core, remote machine outage, and identity mismatch", () => {
    const transport = render({
      issue: { kind: "disconnected", scope: "transport" },
      lastFrameAt: LAST_FRAME,
      onRetry: vi.fn(),
    });
    expect(textOf(byTestID(transport, "terminal-connection-banner"))).toContain(
      "Could not reconnect",
    );
    expect(textOf(byTestID(transport, "terminal-connection-banner-text"))).toContain(
      "Connection to the relay or computer was lost; showing the last frame from 09:07",
    );

    const localCore = render({
      issue: { kind: "disconnected", scope: "local_core" },
      lastFrameAt: LAST_FRAME,
      onRetry: vi.fn(),
    });
    expect(textOf(byTestID(localCore, "terminal-connection-banner"))).toContain(
      "Could not reconnect",
    );
    expect(textOf(byTestID(localCore, "terminal-connection-banner-text"))).toContain(
      "Waiting for the local core",
    );

    const localCoreUnreachable = render({
      issue: { kind: "disconnected", scope: "local_core", coreUnreachable: true },
      lastFrameAt: LAST_FRAME,
      onRetry: vi.fn(),
    });
    expect(textOf(byTestID(localCoreUnreachable, "terminal-connection-banner"))).toContain(
      "Local core unreachable",
    );

    const machineDown = render({
      issue: { kind: "disconnected", scope: "machine_target", targetName: "alpha" },
      lastFrameAt: LAST_FRAME,
      onRetry: vi.fn(),
    });
    expect(textOf(byTestID(machineDown, "terminal-connection-banner"))).toContain(
      "Remote machine disconnected, reconnecting",
    );
    expect(textOf(byTestID(machineDown, "terminal-connection-banner-text"))).toContain(
      "alpha is temporarily unreachable. This computer and other remote machines are unaffected",
    );

    const onSpaces = vi.fn();
    const mismatch = render({
      issue: {
        kind: "disconnected",
        scope: "machine_target",
        targetName: "alpha",
        identityMismatch: true,
      },
      lastFrameAt: LAST_FRAME,
      onRetry: vi.fn(),
      onSpaces,
    });
    expect(textOf(byTestID(mismatch, "terminal-connection-banner"))).toContain(
      "Remote machine identity changed",
    );
    expect(textOf(byTestID(mismatch, "terminal-connection-banner-button"))).toBe(
      "Back to Terminals",
    );
  });
});
