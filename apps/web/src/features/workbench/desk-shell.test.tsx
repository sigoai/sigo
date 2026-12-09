import { act, fireEvent, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { DeskShell, useFilesPhase, useSidebarPhase } from "./desk-shell.tsx";

function PhaseProbe() {
  const sidebarPhase = useSidebarPhase();
  const filesPhase = useFilesPhase();
  return (
    <>
      <output data-testid="sidebar-phase">{sidebarPhase}</output>
      <output data-testid="files-phase">{filesPhase}</output>
    </>
  );
}

function Harness({
  sidebarCollapsed,
  filesOpen = false,
  dimMain = false,
  onFilesOpenChange,
}: {
  sidebarCollapsed: boolean;
  filesOpen?: boolean;
  dimMain?: boolean;
  onFilesOpenChange?: (open: boolean) => void;
}) {
  return (
    <DeskShell
      sidebar={
        <aside className="workbench-sidebar" aria-label="Sidebar">
          <div className="workbench-sidebar-inner">
            <button type="button" data-testid="sidebar-item">
              Sidebar item
            </button>
          </div>
        </aside>
      }
      sidebarCollapsed={sidebarCollapsed}
      dimMain={dimMain}
      filesRail={
        <aside className="workbench-files-rail" aria-label="Files">
          <button type="button" data-testid="files-item">
            Files item
          </button>
        </aside>
      }
      filesOpen={filesOpen}
      onFilesOpenChange={onFilesOpenChange}
      leftAnchor={
        <button
          type="button"
          data-sidebar-toggle=""
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        </button>
      }
      rightAnchor={
        <button
          type="button"
          data-files-toggle=""
          aria-label={filesOpen ? "Hide files" : "Show files"}
        >
          {filesOpen ? "Hide files" : "Show files"}
        </button>
      }
    >
      <div className="workbench-tabs" />
      <div className="workbench-panes">
        <button type="button" data-testid="terminal">
          Terminal
        </button>
        <PhaseProbe />
      </div>
    </DeskShell>
  );
}

function stubRaf() {
  let nextId = 1;
  let now = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id: number) => {
    callbacks.delete(id);
  });

  return {
    step(dtMs = 16) {
      act(() => {
        now += dtMs;
        const pending = Array.from(callbacks.entries());
        callbacks.clear();
        for (const [, cb] of pending) cb(now);
      });
    },
    flush(maxFrames = 120) {
      let count = 0;
      while (callbacks.size > 0 && count < maxFrames) {
        this.step(16);
        count += 1;
      }
    },
  };
}

describe("DeskShell dual-rail spring lifecycle", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("starts settled with no animation on initial mount for both rails", () => {
    const expanded = render(<Harness sidebarCollapsed={false} filesOpen={false} />);
    const expandedShell = expanded.container.querySelector(".workbench-shell");
    expect(expandedShell).toHaveAttribute("data-sidebar", "expanded");
    expect(expandedShell).toHaveAttribute("data-sidebar-phase", "expanded");
    expect(expandedShell).toHaveAttribute("data-files", "closed");
    expect(expandedShell).toHaveAttribute("data-files-phase", "collapsed");
    expect(expanded.getByTestId("sidebar-phase")).toHaveTextContent("expanded");
    expect(expanded.getByTestId("files-phase")).toHaveTextContent("collapsed");
    expect(expanded.container.querySelector<HTMLElement>(".workbench-sidebar")?.inert).toBe(false);
    expect(expanded.container.querySelector<HTMLElement>(".workbench-files-rail")?.inert).toBe(
      true,
    );
    expanded.unmount();

    const bothClosed = render(<Harness sidebarCollapsed={true} filesOpen={true} />);
    const shell = bothClosed.container.querySelector(".workbench-shell");
    expect(shell).toHaveAttribute("data-sidebar", "collapsed");
    expect(shell).toHaveAttribute("data-sidebar-phase", "collapsed");
    expect(shell).toHaveAttribute("data-files", "open");
    expect(shell).toHaveAttribute("data-files-phase", "expanded");
    expect(bothClosed.container.querySelector<HTMLElement>(".workbench-sidebar")?.inert).toBe(true);
    expect(bothClosed.container.querySelector<HTMLElement>(".workbench-files-rail")?.inert).toBe(
      false,
    );
  });

  test("animates sidebar and Files rail smoothly through phases and supports mid-flight reversal", () => {
    const raf = stubRaf();
    const view = render(<Harness sidebarCollapsed={false} filesOpen={false} />);
    const shell = view.container.querySelector(".workbench-shell")!;

    // Collapse sidebar and open Files concurrently.
    view.rerender(<Harness sidebarCollapsed={true} filesOpen={true} />);
    expect(shell).toHaveAttribute("data-sidebar-phase", "collapsing");
    expect(shell).toHaveAttribute("data-files-phase", "expanding");
    expect(shell).toHaveAttribute("data-shell-animating", "true");

    // Step a few frames, then reverse Files mid-flight.
    raf.step(16);
    raf.step(16);
    view.rerender(<Harness sidebarCollapsed={true} filesOpen={false} />);
    expect(shell).toHaveAttribute("data-files-phase", "collapsing");

    raf.flush();
    expect(shell).toHaveAttribute("data-sidebar-phase", "collapsed");
    expect(shell).toHaveAttribute("data-files-phase", "collapsed");
    expect(shell).not.toHaveAttribute("data-shell-animating");
  });

  test("settles immediately on narrow viewports or under reduced motion", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) satisfies MediaQueryList,
    );

    const view = render(<Harness sidebarCollapsed={false} filesOpen={false} />);
    const shell = view.container.querySelector(".workbench-shell")!;

    view.rerender(<Harness sidebarCollapsed={true} filesOpen={true} />);
    expect(shell).toHaveAttribute("data-sidebar-phase", "collapsed");
    expect(shell).toHaveAttribute("data-files-phase", "expanded");
  });

  test("preserves focus on persistent anchors, rescues focus from collapsing rails, and leaves terminal focus intact", () => {
    const view = render(<Harness sidebarCollapsed={false} filesOpen={true} />);
    const leftAnchor = view.getByRole("button", { name: "Collapse sidebar" });
    const rightAnchor = view.getByRole("button", { name: "Hide files" });

    // Focusing persistent anchor keeps focus on the exact same element across toggle.
    leftAnchor.focus();
    view.rerender(<Harness sidebarCollapsed={true} filesOpen={true} />);
    expect(document.activeElement).toBe(leftAnchor);

    // Focusing inside Files rail and closing rescues focus to the persistent right anchor.
    view.getByTestId("files-item").focus();
    view.rerender(<Harness sidebarCollapsed={true} filesOpen={false} />);
    expect(document.activeElement).toBe(rightAnchor);

    // Focusing the terminal keeps terminal focus untouched when either rail toggles.
    const terminal = view.getByTestId("terminal");
    terminal.focus();
    view.rerender(<Harness sidebarCollapsed={false} filesOpen={true} />);
    expect(document.activeElement).toBe(terminal);
  });

  test("dragging the right resize handle past close threshold invokes onFilesOpenChange(false)", () => {
    const raf = stubRaf();
    const onFilesOpenChange = vi.fn();
    const view = render(
      <Harness sidebarCollapsed={false} filesOpen={true} onFilesOpenChange={onFilesOpenChange} />,
    );
    const shell = view.container.querySelector<HTMLElement>(".workbench-shell")!;
    vi.spyOn(shell, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1440,
      bottom: 900,
      width: 1440,
      height: 900,
      toJSON: () => ({}),
    });

    const handle = view.container.querySelector<HTMLElement>('[data-slot="files-resize-handle"]')!;
    fireEvent.pointerDown(handle, { button: 0, clientX: 1152 });
    expect(shell).toHaveAttribute("data-shell-dragging", "true");

    fireEvent.pointerMove(window, { clientX: 1380 });
    fireEvent.pointerUp(window, { clientX: 1380 });
    expect(onFilesOpenChange).toHaveBeenCalledWith(false);
    raf.flush();
  });

  test("renders optional banner slot and toggles data-update-banner only when banner is present", () => {
    const withoutBanner = render(<Harness sidebarCollapsed={false} />);
    const plainShell = withoutBanner.container.querySelector(".workbench-shell");
    expect(plainShell).not.toHaveAttribute("data-update-banner");
    expect(withoutBanner.container.querySelector('[data-slot="desktop-update-banner"]')).toBeNull();
    withoutBanner.unmount();

    const withBanner = render(
      <DeskShell
        sidebar={
          <aside className="workbench-sidebar" aria-label="Sidebar">
            <div className="workbench-sidebar-inner" />
          </aside>
        }
        sidebarCollapsed={false}
        dimMain={false}
        banner={<section aria-label="Update required">Required update</section>}
      >
        <div className="workbench-tabs" />
        <div className="workbench-panes" />
      </DeskShell>,
    );
    const bannerShell = withBanner.container.querySelector(".workbench-shell");
    expect(bannerShell).toHaveAttribute("data-update-banner", "true");
    expect(
      withBanner.container.querySelector('[data-slot="desktop-update-banner"]'),
    ).toHaveTextContent("Required update");
  });

  test("supports keyboard resizing on the separator and stays active under React StrictMode", () => {
    window.localStorage.removeItem("sigo:files-rail-width");
    const raf = stubRaf();
    const view = render(
      <StrictMode>
        <Harness sidebarCollapsed={false} filesOpen={true} />
      </StrictMode>,
    );
    const handle = view.getByRole("separator", { name: "Resize files panel" });
    expect(handle).toHaveAttribute("aria-valuenow", "288");

    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    raf.flush();
    expect(handle).toHaveAttribute("aria-valuenow", "304");

    fireEvent.keyDown(handle, { key: "Home" });
    raf.flush();
    expect(handle).toHaveAttribute("aria-valuenow", "220");
    window.localStorage.removeItem("sigo:files-rail-width");
  });
});
