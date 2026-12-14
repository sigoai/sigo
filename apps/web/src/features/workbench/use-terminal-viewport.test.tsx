import type { TerminalView } from "@sigo/terminal-view";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useEffectEvent } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useTerminalViewport } from "./use-terminal-viewport.tsx";

function stubTerminalView({
  cols = 120,
  rows = 40,
  scrollbackLength = 0,
  offset = 0,
}: {
  cols?: number;
  rows?: number;
  scrollbackLength?: number;
  offset?: number;
}) {
  let currentOffset = offset;
  const scrollTo = vi.fn((next: number) => {
    currentOffset = next;
  });
  const view = {
    cols,
    rows,
    cellSize: { width: 10, height: 20 },
    historyScrollBlocked: undefined,
    getScroll: () => ({ offset: currentOffset, scrollbackLength }),
    scrollTo,
    on: () => () => {},
  } as unknown as TerminalView;
  return { view, scrollTo };
}

function Harness({
  view,
  ownsGrid = false,
  modelTrimmed = false,
  peekScreen,
}: {
  view: TerminalView;
  ownsGrid?: boolean;
  modelTrimmed?: boolean;
  peekScreen?: { getCursor: () => { y: number }; onFrame: (sync: () => void) => void };
}) {
  const { host, viewport, attach, controls, atHistoryTop, historyTrimmed } = useTerminalViewport(
    true,
    "test-target",
    Boolean(peekScreen),
  );
  const attachOnce = useEffectEvent(attach);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    Object.defineProperty(element, "clientWidth", { configurable: true, value: 400 });
    Object.defineProperty(element, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(element, "scrollHeight", {
      configurable: true,
      get: () =>
        Number.parseFloat(
          element.querySelector<HTMLElement>(".terminal-scroll-content")?.style.height || "0",
        ) || 200,
    });
    const handle = attachOnce(
      view,
      {
        sequenceOfRow: (row) => row,
        rowOfSequence: (sequence) => sequence,
        scrollbackText: () => undefined,
        findCachedHistoryRow: () => undefined,
        isHistoryTrimmed: () => modelTrimmed,
        ...(peekScreen && { getCursor: peekScreen.getCursor }),
      },
      () => ownsGrid,
    );
    handle?.reveal();
    if (handle) peekScreen?.onFrame(handle.historySynced);
    return () => handle?.dispose();
  }, [modelTrimmed, ownsGrid, peekScreen, view, viewport]);

  return (
    <div
      className="terminal-presentation"
      data-test-at-top={String(atHistoryTop)}
      data-test-trimmed={String(historyTrimmed)}
    >
      <div ref={viewport} className="terminal-viewport" tabIndex={0}>
        <div className="terminal-scroll-content">
          <div className="terminal-scroll-anchor">
            <div ref={host} className="terminal-canvas-host" />
          </div>
        </div>
      </div>
      {controls}
    </div>
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("renders Fit view and Actual size as explicit non-submit buttons and toggles pressed state", async () => {
  const { view } = stubTerminalView({ cols: 120, rows: 40 });
  render(<Harness view={view} />);

  const fit = screen.getByRole("button", { name: "Fit view" });
  expect(fit).toHaveAttribute("type", "button");
  expect(fit).toHaveAttribute("aria-pressed", "false");
  expect(screen.queryByRole("button", { name: "Actual size" })).toBeNull();

  fireEvent.click(fit);
  const actual = await screen.findByRole("button", { name: "Actual size" });
  expect(fit).toHaveAttribute("aria-pressed", "true");
  expect(actual).toHaveAttribute("type", "button");

  fireEvent.click(actual);
  await waitFor(() => {
    expect(fit).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Actual size" })).toBeNull();
  });
});

test("renders Jump to latest as an explicit non-submit button while reviewing history and returns to latest", () => {
  const { view, scrollTo } = stubTerminalView({
    cols: 40,
    rows: 10,
    scrollbackLength: 60,
    offset: 20,
  });
  render(<Harness view={view} />);

  const latest = screen.getByRole("button", { name: "Jump to latest" });
  expect(latest).toHaveAttribute("type", "button");

  act(() => {
    fireEvent.click(latest);
  });
  expect(scrollTo).toHaveBeenCalledWith(0);
});

test("reports historyTrimmed when byte-capped local VT evicted older pages below the 10,000-line ceiling", () => {
  const { view } = stubTerminalView({
    cols: 124,
    rows: 40,
    scrollbackLength: 8800,
    offset: 8800,
  });
  const { container } = render(<Harness view={view} modelTrimmed />);
  const presentation = container.querySelector(".terminal-presentation");
  expect(presentation).toHaveAttribute("data-test-at-top", "true");
  expect(presentation).toHaveAttribute("data-test-trimmed", "true");
});

test("an actual-size Peek follows the live cursor while the viewport shows the end of history", async () => {
  const { view } = stubTerminalView({ rows: 40, scrollbackLength: 30 });
  let cursorRow = 0;
  let syncFrame: (() => void) | undefined;
  const { container } = render(
    <Harness
      view={view}
      peekScreen={{
        getCursor: () => ({ y: cursorRow }),
        onFrame: (sync) => {
          syncFrame = sync;
        },
      }}
    />,
  );
  const viewport = container.querySelector(".terminal-viewport");
  expect(viewport?.scrollTop).toBe(420);
  cursorRow = 2;
  act(() => syncFrame?.());
  await waitFor(() => expect(viewport?.scrollTop).toBe(460));
  expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
});
