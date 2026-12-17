import { act, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, it, vi } from "vitest";

import { publishFocusedTerminal, useFocusedTerminal } from "./focused-terminal.ts";
import { highlightSendTarget, useIsSendTargetHighlighted } from "./terminal-pane-targets.ts";
import { useNow } from "./use-now.ts";
import { useSpaceChosen, useTabChosen } from "./use-workbench-selection.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

const space = { environmentId: "computer", coreId: "core", spaceId: "space" };
const terminal = { environmentId: "computer", coreId: "core", address: "%1", cwd: null };
const terminalRef = { environmentId: "computer", coreId: "core", terminalId: "%1" };

it("isolates concurrent Workbenches and leaves navigation rows idle during clock and drag updates", () => {
  vi.useFakeTimers();
  const first = createWorkbenchStores();
  const second = createWorkbenchStores();
  const rendered = vi.fn();

  function Navigation({ id }: { id: string }) {
    const selected = useSpaceChosen(space, false);
    const tab = useTabChosen(space, "tab", false);
    rendered(id);
    return <span data-testid={id}>{String(selected && tab)}</span>;
  }

  function Presentation({ id }: { id: string }) {
    const now = useNow();
    const focus = useFocusedTerminal();
    const highlighted = useIsSendTargetHighlighted(undefined, terminalRef);
    return (
      <span data-testid={`${id}-presentation`}>
        {`${now}/${focus?.title ?? "idle"}/${String(highlighted)}`}
      </span>
    );
  }

  const left = render(
    <StrictMode>
      <WorkbenchStoresProvider stores={first}>
        <Navigation id="left" />
        <Presentation id="left" />
      </WorkbenchStoresProvider>
    </StrictMode>,
  );
  const right = render(
    <StrictMode>
      <WorkbenchStoresProvider stores={second}>
        <Navigation id="right" />
        <Presentation id="right" />
      </WorkbenchStoresProvider>
    </StrictMode>,
  );
  try {
    act(() => first.scene.selection.choose({ ...space, tabId: "tab" }));
    expect(screen.getByTestId("left")).toHaveTextContent("true");
    expect(screen.getByTestId("right")).toHaveTextContent("false");
    act(() => {
      const release = publishFocusedTerminal(first, { ...terminal, title: "old" });
      publishFocusedTerminal(first, { ...terminal, title: "current" });
      release();
      publishFocusedTerminal(second, { ...terminal, title: "sibling" });
    });
    expect(screen.getByTestId("left-presentation")).toHaveTextContent("/current/false");
    expect(screen.getByTestId("right-presentation")).toHaveTextContent("/sibling/false");

    rendered.mockClear();
    act(() => {
      vi.advanceTimersByTime(3_000);
      for (let pane = 0; pane < 10; pane += 1) {
        highlightSendTarget(first, { reference: terminalRef, paneId: String(pane) });
      }
    });
    expect(rendered).not.toHaveBeenCalled();
    expect(screen.getByTestId("left-presentation")).toHaveTextContent("/current/true");
    expect(screen.getByTestId("right-presentation")).toHaveTextContent("/sibling/false");
    expect(vi.getTimerCount()).toBe(2);

    const pending = {
      resolve: () => new Promise<never>(() => undefined),
      navigate: async () => undefined,
    };
    act(() => {
      void first.scene.open(pending);
      void second.scene.open(pending);
    });
    const departing = first.scene.snapshot().request?.signal;
    const surviving = second.scene.snapshot().request?.signal;
    expect(departing?.aborted).toBe(false);
    expect(surviving?.aborted).toBe(false);
    left.unmount();
    expect(departing?.aborted).toBe(true);
    expect(surviving?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    const reopened = createWorkbenchStores();
    const remount = render(
      <StrictMode>
        <WorkbenchStoresProvider stores={reopened}>
          <Navigation id="reopened" />
          <Presentation id="reopened" />
        </WorkbenchStoresProvider>
      </StrictMode>,
    );
    expect(screen.getByTestId("reopened")).toHaveTextContent("false");
    expect(screen.getByTestId("reopened-presentation")).toHaveTextContent("/idle/false");
    act(() => second.scene.selection.choose({ ...space, tabId: "tab" }));
    expect(screen.getByTestId("right")).toHaveTextContent("true");
    remount.unmount();
  } finally {
    left.unmount();
    right.unmount();
    vi.useRealTimers();
  }
});
