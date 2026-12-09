import * as testingLibrary from "@testing-library/react";
import { act, fireEvent, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { PaneAttentionBar, PaneExitBar, PaneLostBar, TakeoverBanner } from "./pane-chrome.tsx";
import { resolveWorkbench, WorkbenchContext } from "./workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

function render(node: ReactElement) {
  const stores = createWorkbenchStores();
  return testingLibrary.render(node, {
    wrapper: ({ children }) => (
      <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>
    ),
  });
}

afterEach(() => {
  vi.useRealTimers();
});

function localWorkbench() {
  const workbench = resolveWorkbench({
    host: undefined,
    localEnvironmentId: "env-local",
    service: undefined,
    environmentId: "env-local",
  });
  if (!workbench) throw new Error("Expected local workbench fixture");
  return workbench;
}

describe("PaneExitBar", () => {
  test("renders exit copy with elevated Rerun pill and quiet Close pane action", () => {
    const onRerun = vi.fn();
    const onClose = vi.fn();
    const now = Date.now();
    render(
      <PaneExitBar
        code={1}
        at={now - 120_000}
        rerunning={false}
        rerunError={false}
        onRerun={onRerun}
        onClose={onClose}
      />,
    );

    const bar = document.querySelector('[data-slot="pane-exit"]');
    expect(bar).toHaveTextContent("Process exited · code 1 · 2 min ago");

    const rerun = screen.getByRole("button", { name: "Rerun" });
    expect(rerun).toHaveAttribute("data-variant", "float");
    expect(rerun).toHaveAttribute("data-size", "small");
    fireEvent.click(rerun);
    expect(onRerun).toHaveBeenCalledOnce();

    const close = screen.getByRole("button", { name: "Close pane" });
    expect(close).toHaveAttribute("data-variant", "ghost");
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });

  test("omits Close pane when onClose is absent and surfaces rerun error and busy state", () => {
    const onRerun = vi.fn();
    render(<PaneExitBar code={null} at={null} rerunning rerunError onRerun={onRerun} />);

    expect(screen.queryByRole("button", { name: "Close pane" })).toBeNull();
    const rerun = screen.getByRole("button", { name: "Rerun" });
    expect(rerun).toBeDisabled();
    expect(rerun).toHaveAttribute("aria-busy", "true");
    expect(document.querySelector('[data-slot="pane-exit"]')).toHaveTextContent(
      "Could not rerun; please try again",
    );
  });
});

describe("PaneLostBar", () => {
  test("renders unreachable status with elevated Retry pill and hides Retry when disallowed", () => {
    const onRetry = vi.fn();
    const now = Date.now();
    const { rerender } = render(
      <PaneLostBar
        computer="vps-tokyo"
        since={now - 180_000}
        retrying={false}
        onRetry={onRetry}
        scope="client_transport"
        state="relay_disconnected"
      />,
    );

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("data-slot", "pane-lost-bar");
    expect(status).toHaveAttribute("data-scope", "client_transport");
    expect(status).toHaveAttribute("data-state", "relay_disconnected");
    expect(status).toHaveTextContent(
      "vps-tokyo unreachable for 3 min · this is the view from before it went offline; the agent keeps running",
    );

    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry).toHaveAttribute("data-variant", "float");
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledOnce();

    rerender(
      <PaneLostBar
        computer="vps-tokyo"
        since={now - 180_000}
        retrying={false}
        onRetry={onRetry}
        message="Target identity changed"
        allowRetry={false}
        scope="machine_target"
        target="vps-tokyo"
        state="identity_mismatch"
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Target identity changed");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

describe("TakeoverBanner", () => {
  test("renders alert with device name, optional undelivered keypress, and switch-back guidance", () => {
    const workbench = localWorkbench();
    const { rerender } = render(
      <WorkbenchContext value={workbench}>
        <TakeoverBanner holder={{ kind: "device", name: "iPhone 17 Pro" }} undelivered="y" />
      </WorkbenchContext>,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("data-slot", "pane-takeover");
    expect(alert).toHaveTextContent("iPhone 17 Pro just typed in this terminal");
    expect(alert).toHaveTextContent("Your last keypress y was not delivered.");
    expect(alert).toHaveTextContent(
      "The view now lays out at the other device's size; type here to switch back to this computer's size.",
    );
    expect(alert.querySelector("kbd")).toHaveTextContent("y");

    rerender(
      <WorkbenchContext value={workbench}>
        <TakeoverBanner holder={{ kind: "computer" }} />
      </WorkbenchContext>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Another pane just typed in this terminal");
    expect(screen.getByRole("alert").querySelector("kbd")).toBeNull();
  });
});

describe("pane chrome 0-timer idle and hidden-tab guarantee", () => {
  test("registers zero timers for hidden-tab PaneAttentionBar, PaneExitBar, and PaneLostBar or when timestamps are absent/static", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T12:00:00Z"));
    const now = Date.now();
    const workbench = localWorkbench();

    const { rerender, unmount } = render(
      <WorkbenchContext value={workbench}>
        <PaneAttentionBar since={now - 120_000} others={1} presented={false} />
        <PaneExitBar
          code={0}
          at={now - 120_000}
          rerunning={false}
          rerunError={false}
          onRerun={() => undefined}
          presented={false}
        />
        <PaneLostBar
          computer="vps-tokyo"
          since={now - 180_000}
          retrying={false}
          onRetry={() => undefined}
          presented={false}
        />
      </WorkbenchContext>,
    );
    expect(vi.getTimerCount()).toBe(0);

    // Foreground bars without a live relative timestamp (since === null, at === null, or explicit static message) also register 0 timers.
    rerender(
      <WorkbenchContext value={workbench}>
        <PaneAttentionBar since={null} others={0} presented />
        <PaneExitBar
          code={0}
          at={null}
          rerunning={false}
          rerunError={false}
          onRerun={() => undefined}
          presented
        />
        <PaneLostBar
          computer="vps-tokyo"
          since={now - 180_000}
          retrying={false}
          onRetry={() => undefined}
          message="Target identity changed"
          presented
        />
      </WorkbenchContext>,
    );
    expect(vi.getTimerCount()).toBe(0);

    // Presenting bars with live relative timestamps shares a single 30s interval and updates elapsed labels on tick.
    rerender(
      <WorkbenchContext value={workbench}>
        <PaneAttentionBar since={now - 120_000} others={0} presented />
        <PaneExitBar
          code={1}
          at={now - 120_000}
          rerunning={false}
          rerunError={false}
          onRerun={() => undefined}
          presented
        />
        <PaneLostBar
          computer="vps-tokyo"
          since={now - 180_000}
          retrying={false}
          onRetry={() => undefined}
          presented
        />
      </WorkbenchContext>,
    );
    expect(vi.getTimerCount()).toBe(1);
    expect(document.querySelector('[data-slot="pane-attention"]')).toHaveTextContent(
      "Waiting for reply · 2 min",
    );
    expect(document.querySelector('[data-slot="pane-exit"]')).toHaveTextContent(
      "Process exited · code 1 · 2 min ago",
    );
    expect(document.querySelector('[data-slot="pane-lost-bar"]')).toHaveTextContent(
      "unreachable for 3 min",
    );

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(document.querySelector('[data-slot="pane-attention"]')).toHaveTextContent(
      "Waiting for reply · 3 min",
    );
    expect(document.querySelector('[data-slot="pane-exit"]')).toHaveTextContent(
      "Process exited · code 1 · 3 min ago",
    );
    expect(document.querySelector('[data-slot="pane-lost-bar"]')).toHaveTextContent(
      "unreachable for 4 min",
    );

    // Returning the Tab to hidden immediately tears down the shared interval back to 0 timers.
    rerender(
      <WorkbenchContext value={workbench}>
        <PaneAttentionBar since={now - 120_000} others={0} presented={false} />
        <PaneExitBar
          code={1}
          at={now - 120_000}
          rerunning={false}
          rerunError={false}
          onRerun={() => undefined}
          presented={false}
        />
        <PaneLostBar
          computer="vps-tokyo"
          since={now - 180_000}
          retrying={false}
          onRetry={() => undefined}
          presented={false}
        />
      </WorkbenchContext>,
    );
    expect(vi.getTimerCount()).toBe(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
