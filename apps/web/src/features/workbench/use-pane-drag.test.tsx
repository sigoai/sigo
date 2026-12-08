import type { LayoutNode } from "@sigo/layout/contract";
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { tabKey, type CanvasStage } from "./canvas-stage.ts";
import type { DropZone } from "./pane-drop-zone.ts";
import type { Rect } from "./pane-layout.ts";
import { isDraggableHeaderTarget, usePaneDrag, type ActivePaneDrag } from "./use-pane-drag.ts";

function createMockStage(panes: ReadonlyMap<string, Rect>, layout: Rect) {
  const setDimmedPane = vi.fn();
  const stage = {
    tabGeometry: vi.fn(() => ({ panes, layout })),
    setDimmedPane,
  } as unknown as CanvasStage;
  return { stage, setDimmedPane };
}

function pointerEvent(
  type: string,
  init: { clientX: number; clientY: number; pointerId?: number; button?: number },
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: init.button ?? 0,
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  return event;
}

describe("usePaneDrag (SIGO-436)", () => {
  const panes: ReadonlyMap<string, Rect> = new Map([
    ["p-left", { x: 0, y: 0, width: 400, height: 600 }],
    ["p-right", { x: 406, y: 0, width: 400, height: 600 }],
  ]);
  const layout: Rect = { x: 0, y: 0, width: 806, height: 600 };
  const tab = tabKey("sp-1", "tb-1");

  beforeEach(() => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(16);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete document.documentElement.dataset.paneDragging;
  });

  const twoPaneRowRoot: LayoutNode = {
    id: "row-root",
    type: "row",
    children: [
      { id: "p-left", type: "block" },
      { id: "p-right", type: "block" },
    ],
  };

  function renderHarness(options: {
    enabled?: boolean;
    layoutVersion?: number;
    root?: LayoutNode;
    onDrop?: (paneId: string, target: DropZone) => void;
    onClickFocus?: () => void;
  }) {
    const { stage, setDimmedPane } = createMockStage(panes, layout);
    const onDrop = options.onDrop ?? vi.fn();
    const onClickFocus = options.onClickFocus ?? vi.fn();
    let latest: ActivePaneDrag | null = null;

    function Harness({ layoutVersion }: { layoutVersion: number | undefined }) {
      const host = useRef<HTMLDivElement>(null);
      const drag = usePaneDrag({
        enabled: options.enabled ?? true,
        layoutVersion,
        root: options.root ?? twoPaneRowRoot,
        stage,
        tab,
        stageHost: host,
        onDrop,
      });
      latest = drag.active;
      return (
        <div ref={host} data-testid="stage">
          <section data-slot="pane-card" data-layout-pane="p-left">
            <header
              data-slot="pane-card-head"
              data-draggable={options.enabled === false ? undefined : "true"}
              onPointerDown={(event) =>
                drag.startDrag(event, "p-left", { title: "Left", agent: "claude" }, onClickFocus)
              }
            >
              <button type="button" data-slot="pane-title-trigger">
                <span data-slot="pane-title">Left</span>
              </button>
              <div data-slot="pane-view-switch">
                <button type="button" role="tab">
                  Terminal
                </button>
              </div>
              <button type="button" data-pane-menu="">
                Menu
              </button>
              <button type="button">Reconnect terminal</button>
            </header>
          </section>
        </div>
      );
    }

    const view = render(<Harness layoutVersion={options.layoutVersion ?? 1} />);
    const stageEl = view.container.querySelector<HTMLElement>('[data-testid="stage"]')!;
    vi.spyOn(stageEl, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 806, 600),
    );
    return {
      ...view,
      rerenderVersion: (nextVersion: number | undefined) =>
        view.rerender(<Harness layoutVersion={nextVersion} />),
      stage,
      setDimmedPane,
      onDrop,
      onClickFocus,
      active: () => latest,
    };
  }

  test("below 4px movement does not activate drag and triggers click focus on release", () => {
    const { container, setDimmedPane, onDrop, onClickFocus, active } = renderHarness({});
    const title = container.querySelector('[data-slot="pane-title"]')!;

    act(() => {
      title.dispatchEvent(pointerEvent("pointerdown", { clientX: 50, clientY: 16 }));
      window.dispatchEvent(pointerEvent("pointermove", { clientX: 52, clientY: 18 }));
    });
    expect(active()).toBeNull();
    expect(setDimmedPane).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.paneDragging).toBeUndefined();

    act(() => {
      window.dispatchEvent(pointerEvent("pointerup", { clientX: 52, clientY: 18 }));
    });
    expect(onClickFocus).toHaveBeenCalledTimes(1);
    expect(onDrop).not.toHaveBeenCalled();
  });

  test("dragging >= 4px over another pane activates drag, dims source, drops center swap without focusing, and cleans up", () => {
    const { container, setDimmedPane, onDrop, onClickFocus, active } = renderHarness({});
    const title = container.querySelector('[data-slot="pane-title"]')!;

    act(() => {
      title.dispatchEvent(pointerEvent("pointerdown", { clientX: 50, clientY: 16 }));
      window.dispatchEvent(pointerEvent("pointermove", { clientX: 600, clientY: 300 }));
    });
    expect(active()).toMatchObject({
      paneId: "p-left",
      title: "Left",
      agent: "claude",
      zone: { paneId: "p-right", zone: "center" },
    });
    expect(setDimmedPane).toHaveBeenCalledWith(tab, "p-left");
    expect(document.documentElement.dataset.paneDragging).toBe("");

    act(() => {
      window.dispatchEvent(pointerEvent("pointerup", { clientX: 600, clientY: 300 }));
    });
    expect(onDrop).toHaveBeenCalledWith("p-left", { paneId: "p-right", zone: "center" });
    expect(onClickFocus).not.toHaveBeenCalled();
    expect(active()).toBeNull();
    expect(setDimmedPane).toHaveBeenLastCalledWith(tab, undefined);
    expect(document.documentElement.dataset.paneDragging).toBeUndefined();
  });

  test("Escape cancels active drag, blocks key propagation, restores state, and does not drop", () => {
    const { container, setDimmedPane, onDrop, onClickFocus, active } = renderHarness({});
    const title = container.querySelector('[data-slot="pane-title"]')!;
    const leaked = vi.fn();
    window.addEventListener("keydown", leaked);

    act(() => {
      title.dispatchEvent(pointerEvent("pointerdown", { clientX: 50, clientY: 16 }));
      window.dispatchEvent(pointerEvent("pointermove", { clientX: 500, clientY: 200 }));
    });
    expect(active()).not.toBeNull();

    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(esc);
    });
    window.removeEventListener("keydown", leaked);

    expect(esc.defaultPrevented).toBe(true);
    expect(leaked).not.toHaveBeenCalled();
    expect(active()).toBeNull();
    expect(setDimmedPane).toHaveBeenLastCalledWith(tab, undefined);
    expect(document.documentElement.dataset.paneDragging).toBeUndefined();
    expect(onDrop).not.toHaveBeenCalled();
    expect(onClickFocus).not.toHaveBeenCalled();
  });

  test("dropping on self or outside panes cancels without calling onDrop", () => {
    const { container, onDrop, active } = renderHarness({});
    const title = container.querySelector('[data-slot="pane-title"]')!;

    act(() => {
      title.dispatchEvent(pointerEvent("pointerdown", { clientX: 50, clientY: 16 }));
      window.dispatchEvent(pointerEvent("pointermove", { clientX: 100, clientY: 200 }));
    });
    expect(active()?.zone).toBeNull();

    act(() => {
      window.dispatchEvent(pointerEvent("pointerup", { clientX: 100, clientY: 200 }));
    });
    expect(onDrop).not.toHaveBeenCalled();
    expect(active()).toBeNull();
  });

  test("ignores interactive controls in header and never starts drag when disabled", () => {
    const { container, onDrop, active } = renderHarness({});
    const title = container.querySelector('[data-slot="pane-title"]')!;
    const menu = container.querySelector("[data-pane-menu]")!;
    const viewTab = container.querySelector('[data-slot="pane-view-switch"] button')!;
    const reconnect = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Reconnect terminal",
    )!;

    expect(isDraggableHeaderTarget(title)).toBe(true);
    expect(isDraggableHeaderTarget(menu)).toBe(false);
    expect(isDraggableHeaderTarget(viewTab)).toBe(false);
    expect(isDraggableHeaderTarget(reconnect)).toBe(false);

    for (const control of [menu, viewTab, reconnect]) {
      act(() => {
        control.dispatchEvent(pointerEvent("pointerdown", { clientX: 50, clientY: 16 }));
        window.dispatchEvent(pointerEvent("pointermove", { clientX: 500, clientY: 200 }));
        window.dispatchEvent(pointerEvent("pointerup", { clientX: 500, clientY: 200 }));
      });
      expect(active()).toBeNull();
      expect(onDrop).not.toHaveBeenCalled();
    }

    const disabled = renderHarness({ enabled: false });
    const disabledTitle = disabled.container.querySelector('[data-slot="pane-title"]')!;
    act(() => {
      disabledTitle.dispatchEvent(pointerEvent("pointerdown", { clientX: 50, clientY: 16 }));
      window.dispatchEvent(pointerEvent("pointermove", { clientX: 500, clientY: 200 }));
    });
    expect(disabled.active()).toBeNull();
  });

  test("cancels active drag immediately when layoutVersion changes without emitting onDrop (SIGO-438)", () => {
    const { container, rerenderVersion, setDimmedPane, onDrop, onClickFocus, active } =
      renderHarness({ layoutVersion: 1 });
    const title = container.querySelector('[data-slot="pane-title"]')!;

    act(() => {
      title.dispatchEvent(pointerEvent("pointerdown", { clientX: 50, clientY: 16 }));
      window.dispatchEvent(pointerEvent("pointermove", { clientX: 500, clientY: 200 }));
    });
    expect(active()).not.toBeNull();
    expect(document.documentElement.dataset.paneDragging).toBe("");
    expect(setDimmedPane).toHaveBeenLastCalledWith(tab, "p-left");

    act(() => {
      rerenderVersion(2);
    });
    expect(active()).toBeNull();
    expect(document.documentElement.dataset.paneDragging).toBeUndefined();
    expect(setDimmedPane).toHaveBeenLastCalledWith(tab, undefined);

    // Releasing the pointer after cancellation must neither drop nor focus.
    act(() => {
      window.dispatchEvent(pointerEvent("pointerup", { clientX: 500, clientY: 200 }));
    });
    expect(onDrop).not.toHaveBeenCalled();
    expect(onClickFocus).not.toHaveBeenCalled();
  });

  test("moving 4px along a top-row source pane title bar stays null and outer edge uses exact post-insert root share", () => {
    const { container, onDrop, active } = renderHarness({ root: twoPaneRowRoot });
    const title = container.querySelector('[data-slot="pane-title"]')!;

    // Drag 8px horizontally along p-left's own title bar (y=16 <= 24px outer top strip): must cancel on self, not root:top.
    act(() => {
      title.dispatchEvent(pointerEvent("pointerdown", { clientX: 50, clientY: 16 }));
      window.dispatchEvent(pointerEvent("pointermove", { clientX: 58, clientY: 16 }));
    });
    expect(active()?.zone).toBeNull();
    expect(active()?.overlayRect).toBeNull();

    // Drag to right outer 24px strip over p-right: row[p-left, p-right] -> root:right produces 2 root children -> 50% width (403px).
    act(() => {
      window.dispatchEvent(pointerEvent("pointermove", { clientX: 796, clientY: 300 }));
    });
    expect(active()?.zone).toEqual({ paneId: "root", zone: "right" });
    expect(active()?.overlayRect).toEqual({ x: 403, y: 0, width: 403, height: 600 });

    act(() => {
      window.dispatchEvent(pointerEvent("pointerup", { clientX: 796, clientY: 300 }));
    });
    expect(onDrop).toHaveBeenCalledWith("p-left", { paneId: "root", zone: "right" });
  });
});
