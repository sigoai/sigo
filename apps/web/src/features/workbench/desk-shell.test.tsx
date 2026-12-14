import { act, fireEvent, render } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, test, vi } from "vitest";

import { DeskShell, useRightRailHost, useRightRailPhase, useSidebarPhase } from "./desk-shell.tsx";
import type { RightRailProfile } from "./shell-motion.ts";

function PhaseProbe() {
  const sidebarPhase = useSidebarPhase();
  const rightRailPhase = useRightRailPhase();
  return (
    <>
      <output data-testid="sidebar-phase">{sidebarPhase}</output>
      <output data-testid="right-rail-phase">{rightRailPhase}</output>
    </>
  );
}

function PortaledRightPanel({ children }: { children: ReactNode }) {
  const host = useRightRailHost();
  if (!host) return null;
  return createPortal(children, host);
}

function Harness({
  sidebarCollapsed,
  rightRailProfile = "files",
  rightRailOpen = false,
  onRightRailOpenChange,
  portalContent,
}: {
  sidebarCollapsed: boolean;
  rightRailProfile?: RightRailProfile;
  rightRailOpen?: boolean;
  onRightRailOpenChange?: (open: boolean) => void;
  portalContent?: ReactNode;
}) {
  const showRightAnchor = rightRailProfile !== "none";
  const rightAnchorLabel =
    rightRailProfile === "bot-home"
      ? rightRailOpen
        ? "Hide Bot home"
        : "Show Bot home"
      : rightRailOpen
        ? "Hide files"
        : "Show files";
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
      rightRail={
        <aside
          className="workbench-right-rail-surface"
          aria-label="Files"
          hidden={rightRailProfile !== "files"}
          inert={rightRailProfile !== "files"}
        >
          <button type="button" data-testid="files-item">
            Files item
          </button>
        </aside>
      }
      rightRailProfile={rightRailProfile}
      rightRailOpen={rightRailOpen}
      onRightRailOpenChange={onRightRailOpenChange}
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
        showRightAnchor ? (
          <button type="button" data-right-rail-toggle="" aria-label={rightAnchorLabel}>
            {rightAnchorLabel}
          </button>
        ) : null
      }
    >
      <div className="workbench-tabs" />
      <div className="workbench-panes">
        <button type="button" data-testid="terminal">
          Terminal
        </button>
        <PhaseProbe />
        {portalContent && <PortaledRightPanel>{portalContent}</PortaledRightPanel>}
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
    window.localStorage.removeItem("sigo:files-rail-width");
    window.localStorage.removeItem("sigo:bot-home-rail-width");
  });

  test("starts settled with no animation on initial mount for both rails", () => {
    const expanded = render(<Harness sidebarCollapsed={false} rightRailOpen={false} />);
    const expandedShell = expanded.container.querySelector(".workbench-shell");
    expect(expandedShell).toHaveAttribute("data-sidebar", "expanded");
    expect(expandedShell).toHaveAttribute("data-sidebar-phase", "expanded");
    expect(expandedShell).toHaveAttribute("data-right-rail", "closed");
    expect(expandedShell).toHaveAttribute("data-right-rail-phase", "collapsed");
    expect(expandedShell).toHaveAttribute("data-right-rail-profile", "files");
    expect(expanded.getByTestId("sidebar-phase")).toHaveTextContent("expanded");
    expect(expanded.getByTestId("right-rail-phase")).toHaveTextContent("collapsed");
    expect(expanded.container.querySelector<HTMLElement>(".workbench-sidebar")?.inert).toBe(false);
    expect(
      expanded.container.querySelector<HTMLElement>(".workbench-right-rail-inner")?.inert,
    ).toBe(true);
    expanded.unmount();

    const bothChanged = render(<Harness sidebarCollapsed={true} rightRailOpen={true} />);
    const shell = bothChanged.container.querySelector(".workbench-shell");
    expect(shell).toHaveAttribute("data-sidebar", "collapsed");
    expect(shell).toHaveAttribute("data-sidebar-phase", "collapsed");
    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    expect(bothChanged.container.querySelector<HTMLElement>(".workbench-sidebar")?.inert).toBe(
      true,
    );
    expect(
      bothChanged.container.querySelector<HTMLElement>(".workbench-right-rail-inner")?.inert,
    ).toBe(false);
  });

  test("animates sidebar and right rail smoothly through phases and supports mid-flight reversal", () => {
    const raf = stubRaf();
    const view = render(<Harness sidebarCollapsed={false} rightRailOpen={false} />);
    const shell = view.container.querySelector(".workbench-shell")!;

    // Collapse sidebar and open right rail concurrently.
    view.rerender(<Harness sidebarCollapsed={true} rightRailOpen={true} />);
    expect(shell).toHaveAttribute("data-sidebar-phase", "collapsing");
    expect(shell).toHaveAttribute("data-right-rail-phase", "expanding");
    expect(shell).toHaveAttribute("data-shell-animating", "true");

    // Step a few frames, then reverse right rail mid-flight.
    raf.step(16);
    raf.step(16);
    view.rerender(<Harness sidebarCollapsed={true} rightRailOpen={false} />);
    expect(shell).toHaveAttribute("data-right-rail-phase", "collapsing");

    raf.flush();
    expect(shell).toHaveAttribute("data-sidebar-phase", "collapsed");
    expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");
    expect(shell).not.toHaveAttribute("data-shell-animating");
  });

  test("settles immediately under reduced motion in both push and overlay modes", () => {
    let isNarrow = false;
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches:
            query === "(prefers-reduced-motion: reduce)" ||
            (query === "(max-width: 720px)" && isNarrow),
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) satisfies MediaQueryList,
    );

    // Push mode under reduced motion settles instantaneously.
    const view = render(<Harness sidebarCollapsed={false} rightRailOpen={false} />);
    const shell = view.container.querySelector(".workbench-shell")!;

    view.rerender(<Harness sidebarCollapsed={true} rightRailOpen={true} />);
    expect(shell).not.toHaveAttribute("data-right-rail-overlay");
    expect(shell).toHaveAttribute("data-sidebar-phase", "collapsed");
    expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    expect(shell).not.toHaveAttribute("data-shell-animating");
    view.unmount();

    // Overlay mode (<=720px) under reduced motion also settles instantaneously on open and close.
    isNarrow = true;
    const overlayView = render(<Harness sidebarCollapsed={false} rightRailOpen={false} />);
    const overlayShell = overlayView.container.querySelector(".workbench-shell")!;

    overlayView.rerender(<Harness sidebarCollapsed={false} rightRailOpen={true} />);
    expect(overlayShell).toHaveAttribute("data-right-rail-overlay", "true");
    expect(overlayShell).toHaveAttribute("data-right-rail-phase", "expanded");
    expect(overlayShell).not.toHaveAttribute("data-shell-animating");

    overlayView.rerender(<Harness sidebarCollapsed={false} rightRailOpen={false} />);
    expect(overlayShell).toHaveAttribute("data-right-rail-phase", "collapsed");
    expect(overlayShell).not.toHaveAttribute("data-shell-animating");
  });

  test("preserves focus on persistent anchors, rescues focus from collapsing rails, and leaves terminal focus intact", () => {
    const view = render(<Harness sidebarCollapsed={false} rightRailOpen={true} />);
    const leftAnchor = view.getByRole("button", { name: "Collapse sidebar" });
    const rightAnchor = view.getByRole("button", { name: "Hide files" });

    // Focusing persistent anchor keeps focus on the exact same element across toggle.
    leftAnchor.focus();
    view.rerender(<Harness sidebarCollapsed={true} rightRailOpen={true} />);
    expect(document.activeElement).toBe(leftAnchor);

    // Focusing inside right rail and closing rescues focus to the persistent right anchor.
    view.getByTestId("files-item").focus();
    view.rerender(<Harness sidebarCollapsed={true} rightRailOpen={false} />);
    expect(document.activeElement).toBe(rightAnchor);

    // Focusing the right-rail resize separator and closing rescues focus to the persistent right anchor instead of document.body.
    view.rerender(<Harness sidebarCollapsed={true} rightRailOpen={true} />);
    const resizeHandle = view.getByRole("separator", { name: "Resize files panel" });
    resizeHandle.focus();
    expect(document.activeElement).toBe(resizeHandle);
    view.rerender(<Harness sidebarCollapsed={true} rightRailOpen={false} />);
    expect(document.activeElement).toBe(rightAnchor);

    // Focusing the terminal keeps terminal focus untouched when either rail toggles.
    const terminal = view.getByTestId("terminal");
    terminal.focus();
    view.rerender(<Harness sidebarCollapsed={false} rightRailOpen={true} />);
    expect(document.activeElement).toBe(terminal);
  });

  test("exposes right-rail inner Portal host and synchronizes inert and focus rescue for portaled panels", () => {
    const view = render(
      <Harness
        sidebarCollapsed={false}
        rightRailProfile="bot-home"
        rightRailOpen={true}
        portalContent={
          <aside data-testid="portaled-bot-home" aria-label="Bot home">
            <button type="button" data-testid="bot-home-item">
              Bot home action
            </button>
          </aside>
        }
      />,
    );

    const innerHost = view.container.querySelector<HTMLElement>(".workbench-right-rail-inner")!;
    const portaled = view.getByTestId("portaled-bot-home");
    expect(innerHost.contains(portaled)).toBe(true);
    expect(innerHost.inert).toBe(false);

    const rightAnchor = view.getByRole("button", { name: "Hide Bot home" });
    view.getByTestId("bot-home-item").focus();

    view.rerender(
      <Harness
        sidebarCollapsed={false}
        rightRailProfile="bot-home"
        rightRailOpen={false}
        portalContent={
          <aside data-testid="portaled-bot-home" aria-label="Bot home">
            <button type="button" data-testid="bot-home-item">
              Bot home action
            </button>
          </aside>
        }
      />,
    );

    expect(innerHost.inert).toBe(true);
    expect(document.activeElement).toBe(rightAnchor);
  });

  test("snaps across files, bot-home, and none profiles while preserving mounted inline rail and profile resize bounds", () => {
    const raf = stubRaf();
    const view = render(
      <Harness sidebarCollapsed={false} rightRailProfile="files" rightRailOpen={true} />,
    );
    const shell = view.container.querySelector<HTMLElement>(".workbench-shell")!;

    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    expect(shell).toHaveAttribute("data-right-rail-profile", "files");
    const filesHandle = view.getByRole("separator", { name: "Resize files panel" });
    expect(filesHandle).toHaveAttribute("aria-valuemin", "220");
    expect(filesHandle).toHaveAttribute("aria-valuemax", "480");
    expect(filesHandle).toHaveAttribute("aria-valuenow", "288");

    // Switch to none (e.g. Workspaces): snaps collapsed immediately, removes data-right-rail, keeps inline Files rail mounted.
    view.rerender(
      <Harness sidebarCollapsed={false} rightRailProfile="none" rightRailOpen={true} />,
    );
    expect(shell).not.toHaveAttribute("data-right-rail");
    expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");
    expect(shell).toHaveAttribute("data-right-rail-profile", "none");
    expect(shell).not.toHaveAttribute("data-shell-animating");
    expect(view.queryByRole("separator")).toBeNull();
    expect(view.getByTestId("files-item")).toBeInTheDocument();

    // Switch to bot-home: snaps open to 340px with [280, 480] bounds.
    view.rerender(
      <Harness sidebarCollapsed={false} rightRailProfile="bot-home" rightRailOpen={true} />,
    );
    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    expect(shell).toHaveAttribute("data-right-rail-profile", "bot-home");
    expect(shell).not.toHaveAttribute("data-shell-animating");
    const botHandle = view.getByRole("separator", { name: "Resize Bot home panel" });
    expect(botHandle).toHaveAttribute("aria-valuemin", "280");
    expect(botHandle).toHaveAttribute("aria-valuemax", "480");
    expect(botHandle).toHaveAttribute("aria-valuenow", "340");

    fireEvent.keyDown(botHandle, { key: "Home" });
    raf.flush();
    expect(botHandle).toHaveAttribute("aria-valuenow", "280");

    // Returning to files restores files' independent 288px width without animating.
    view.rerender(
      <Harness sidebarCollapsed={false} rightRailProfile="files" rightRailOpen={true} />,
    );
    expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    expect(shell).not.toHaveAttribute("data-shell-animating");
    expect(view.getByRole("separator", { name: "Resize files panel" })).toHaveAttribute(
      "aria-valuenow",
      "288",
    );
  });

  test("dragging the right resize handle past close threshold invokes onRightRailOpenChange(false)", () => {
    const raf = stubRaf();
    const onRightRailOpenChange = vi.fn();
    const view = render(
      <Harness
        sidebarCollapsed={false}
        rightRailOpen={true}
        onRightRailOpenChange={onRightRailOpenChange}
      />,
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

    const handle = view.container.querySelector<HTMLElement>(
      '[data-slot="right-rail-resize-handle"]',
    )!;
    fireEvent.pointerDown(handle, { button: 0, clientX: 1152 });
    expect(shell).toHaveAttribute("data-shell-dragging", "true");

    fireEvent.pointerMove(window, { clientX: 1380 });
    fireEvent.pointerUp(window, { clientX: 1380 });
    expect(onRightRailOpenChange).toHaveBeenCalledWith(false);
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
        <Harness sidebarCollapsed={false} rightRailOpen={true} />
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

  test("renders overlay scrim on <=720px and >720px medium-narrow viewports, hides resize handle at <=720px, and returns focus on scrim click", () => {
    const raf = stubRaf();
    let isNarrow = true;
    const matchMediaListeners = new Set<() => void>();
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: query === "(max-width: 720px)" ? isNarrow : false,
          media: query,
          onchange: null,
          addEventListener: (_event: string, listener: EventListenerOrEventListenerObject) => {
            if (typeof listener === "function")
              matchMediaListeners.add(() => listener(new Event("change")));
          },
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) satisfies MediaQueryList,
    );

    const onRightRailOpenChange = vi.fn();
    const view = render(
      <Harness
        sidebarCollapsed={false}
        rightRailProfile="files"
        rightRailOpen={true}
        onRightRailOpenChange={onRightRailOpenChange}
      />,
    );
    const shell = view.container.querySelector<HTMLElement>(".workbench-shell")!;

    // At <=720px: overlay active, scrim visible, resize handle hidden.
    expect(shell).toHaveAttribute("data-right-rail-overlay", "true");
    const scrim = view.container.querySelector<HTMLElement>('[data-slot="right-rail-scrim"]');
    expect(scrim).not.toBeNull();
    expect(scrim).toHaveAttribute("aria-hidden", "true");
    expect(view.queryByRole("separator")).toBeNull();

    // Clicking scrim dismisses drawer and returns keyboard focus to right anchor toggle.
    const rightAnchor = view.getByRole("button", { name: "Hide files" });
    view.getByTestId("terminal").focus();
    fireEvent.click(scrim!);
    expect(onRightRailOpenChange).toHaveBeenCalledWith(false);
    expect(document.activeElement).toBe(rightAnchor);

    // Closing hides the scrim.
    view.rerender(
      <Harness
        sidebarCollapsed={false}
        rightRailProfile="files"
        rightRailOpen={false}
        onRightRailOpenChange={onRightRailOpenChange}
      />,
    );
    expect(view.container.querySelector('[data-slot="right-rail-scrim"]')).toBeNull();

    // Medium-narrow desktop (840px, >720px): overlay + scrim remain active AND resize handle stays draggable.
    isNarrow = false;
    vi.spyOn(shell, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 840,
      bottom: 900,
      width: 840,
      height: 900,
      toJSON: () => ({}),
    });
    act(() => {
      for (const listener of matchMediaListeners) listener();
    });
    onRightRailOpenChange.mockClear();
    view.rerender(
      <Harness
        sidebarCollapsed={false}
        rightRailProfile="files"
        rightRailOpen={true}
        onRightRailOpenChange={onRightRailOpenChange}
      />,
    );
    raf.flush();
    expect(shell).toHaveAttribute("data-right-rail-overlay", "true");
    expect(view.container.querySelector('[data-slot="right-rail-scrim"]')).not.toBeNull();
    const mediumHandle = view.getByRole("separator", { name: "Resize files panel" });
    fireEvent.pointerDown(mediumHandle, { button: 0, clientX: 552 });
    expect(shell).toHaveAttribute("data-shell-dragging", "true");
    fireEvent.pointerMove(window, { clientX: 760 });
    fireEvent.pointerUp(window, { clientX: 760 });
    expect(onRightRailOpenChange).toHaveBeenCalledWith(false);
    raf.flush();
  });

  test("dismisses open overlay right rail on Escape with focus return while ignoring push mode and nested dialogs", () => {
    let isNarrow = false;
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: query === "(max-width: 720px)" ? isNarrow : false,
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) satisfies MediaQueryList,
    );

    // Wide push mode: Escape must NOT close the right rail.
    const onPushClose = vi.fn();
    const pushView = render(
      <Harness
        sidebarCollapsed={false}
        rightRailProfile="files"
        rightRailOpen={true}
        onRightRailOpenChange={onPushClose}
      />,
    );
    const pushShell = pushView.container.querySelector<HTMLElement>(".workbench-shell")!;
    expect(pushShell).not.toHaveAttribute("data-right-rail-overlay");
    expect(pushView.container.querySelector('[data-slot="right-rail-scrim"]')).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onPushClose).not.toHaveBeenCalled();
    pushView.unmount();

    // Narrow overlay mode: Escape closes drawer unless swallowed by inner handler or active dialog/menu.
    isNarrow = true;
    const onOverlayClose = vi.fn();
    const overlayView = render(
      <Harness
        sidebarCollapsed={false}
        rightRailProfile="bot-home"
        rightRailOpen={true}
        onRightRailOpenChange={onOverlayClose}
        portalContent={
          <div data-testid="bot-home-body">
            <input
              data-testid="inner-filter"
              onKeyDown={(event) => {
                if (event.key === "Escape") event.preventDefault();
              }}
            />
          </div>
        }
      />,
    );

    // Inner handler preventing default keeps overlay open.
    fireEvent.keyDown(overlayView.getByTestId("inner-filter"), { key: "Escape" });
    expect(onOverlayClose).not.toHaveBeenCalled();

    // Active modal dialog keeps overlay open.
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.appendChild(modal);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onOverlayClose).not.toHaveBeenCalled();
    modal.remove();

    // Plain Escape dismisses overlay and restores focus to right anchor toggle.
    const rightAnchor = overlayView.getByRole("button", { name: "Hide Bot home" });
    overlayView.getByTestId("terminal").focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onOverlayClose).toHaveBeenCalledWith(false);
    expect(document.activeElement).toBe(rightAnchor);
  });

  test("intercepts Escape in capture phase when focus stays in background terminal input behind scrim while yielding to dialogs and inner rail controls", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: query === "(max-width: 720px)",
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) satisfies MediaQueryList,
    );

    const onOverlayClose = vi.fn();
    const backgroundTerminalEscape = vi.fn((event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
    });

    const view = render(
      <Harness
        sidebarCollapsed={false}
        rightRailProfile="bot-home"
        rightRailOpen={true}
        onRightRailOpenChange={onOverlayClose}
        portalContent={
          <div data-testid="bot-home-body">
            <button type="button" data-testid="rail-normal-button">
              Normal rail button
            </button>
          </div>
        }
      />,
    );

    // Simulate a background terminal textarea behind the scrim that swallows Escape.
    const terminalInput = document.createElement("textarea");
    terminalInput.dataset.testid = "background-terminal-input";
    terminalInput.addEventListener("keydown", backgroundTerminalEscape);
    view.container.querySelector(".workbench-panes")!.appendChild(terminalInput);

    const rightAnchor = view.getByRole("button", { name: "Hide Bot home" });
    terminalInput.focus();
    expect(document.activeElement).toBe(terminalInput);

    // Pressing Escape while focused behind the scrim closes the overlay drawer and never reaches the terminal handler.
    fireEvent.keyDown(terminalInput, { key: "Escape" });
    expect(onOverlayClose).toHaveBeenCalledTimes(1);
    expect(onOverlayClose).toHaveBeenCalledWith(false);
    expect(backgroundTerminalEscape).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(rightAnchor);

    // Pressing Escape on normal content inside the right rail still closes the overlay drawer.
    onOverlayClose.mockClear();
    const normalButton = view.getByTestId("rail-normal-button");
    normalButton.focus();
    fireEvent.keyDown(normalButton, { key: "Escape" });
    expect(onOverlayClose).toHaveBeenCalledTimes(1);
    expect(onOverlayClose).toHaveBeenCalledWith(false);
    expect(document.activeElement).toBe(rightAnchor);

    // An active dialog still receives Escape without dismissing the right-rail overlay.
    onOverlayClose.mockClear();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const dialogInput = document.createElement("input");
    const dialogEscape = vi.fn();
    dialogInput.addEventListener("keydown", dialogEscape);
    dialog.appendChild(dialogInput);
    document.body.appendChild(dialog);
    dialogInput.focus();

    fireEvent.keyDown(dialogInput, { key: "Escape" });
    expect(onOverlayClose).not.toHaveBeenCalled();
    expect(dialogEscape).toHaveBeenCalledTimes(1);
    dialog.remove();
  });
});
