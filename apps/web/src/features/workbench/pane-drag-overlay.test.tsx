import { act, render, screen } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { MotionProvider, transitions } from "../../ui/motion/index.ts";
import { dropZoneTransition, PaneDragOverlay } from "./pane-drag-overlay.tsx";
import type { ActivePaneDrag } from "./use-pane-drag.ts";

let reducedMatches = false;
const reducedListeners = new Set<() => void>();
const reducedLists = new Set<{ onchange: ((event: Event) => void) | null }>();

function setReducedMotion(matches: boolean) {
  reducedMatches = matches;
  act(() => {
    for (const listener of reducedListeners) listener();
    for (const list of reducedLists) list.onchange?.(new Event("change"));
  });
}

function renderOverlay(active: ActivePaneDrag | null) {
  return render(
    <MotionProvider skipAnimations>
      <PaneDragOverlay active={active} />
    </MotionProvider>,
  );
}

describe("PaneDragOverlay", () => {
  beforeAll(() => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const isReduced = query.includes("prefers-reduced-motion");
      const list = {
        get matches() {
          return isReduced ? reducedMatches : false;
        },
        media: query,
        onchange: null,
        addEventListener: (_type: string, listener: () => void) => {
          if (isReduced) reducedListeners.add(listener);
        },
        removeEventListener: (_type: string, listener: () => void) => {
          if (isReduced) reducedListeners.delete(listener);
        },
        addListener: (listener: () => void) => {
          if (isReduced) reducedListeners.add(listener);
        },
        removeListener: (listener: () => void) => {
          if (isReduced) reducedListeners.delete(listener);
        },
        dispatchEvent: () => true,
      };
      if (isReduced) reducedLists.add(list);
      return list as unknown as MediaQueryList;
    });
  });

  afterAll(() => {
    reducedMatches = false;
    reducedListeners.clear();
    reducedLists.clear();
    vi.restoreAllMocks();
  });

  test("renders edge, swap, and outer drop zones with PaneCard attributes, geometry, and swap icon only on center", () => {
    setReducedMotion(false);
    const base: ActivePaneDrag = {
      paneId: "p-left",
      title: "Codex review",
      agent: "Codex",
      pointer: { x: 240, y: 120 },
      zone: { paneId: "p-right", zone: "left" },
      overlayRect: { x: 409, y: 12, width: 191, height: 576 },
    };

    const { rerender } = renderOverlay(base);

    const leftZone = screen.getByRole("region", { name: "Drop to the left of this pane" });
    expect(leftZone.dataset.zone).toBe("left");
    expect(leftZone.dataset.outer).toBeUndefined();
    expect(leftZone.style.left).toBe("409px");
    expect(leftZone.style.width).toBe("191px");
    expect(leftZone.querySelector("svg")).toBeNull();

    // Switching to center keeps the same overlay element under normal motion so layout projection morphs it.
    rerender(
      <MotionProvider skipAnimations>
        <PaneDragOverlay
          active={{
            ...base,
            zone: { paneId: "p-right", zone: "center" },
            overlayRect: { x: 409, y: 12, width: 385, height: 576 },
          }}
        />
      </MotionProvider>,
    );
    const swapZone = screen.getByRole("region", { name: "Swap with this pane" });
    expect(swapZone).toBe(leftZone);
    expect(swapZone.dataset.zone).toBe("center");
    expect(swapZone.dataset.outer).toBeUndefined();
    expect(swapZone.style.width).toBe("385px");
    expect(swapZone.querySelector("svg")?.getAttribute("width")).toBe("28");

    // Switching to an outer layout edge marks `data-outer` (CSS removes border-radius cleanly) and clears the swap icon.
    rerender(
      <MotionProvider skipAnimations>
        <PaneDragOverlay
          active={{
            ...base,
            zone: { paneId: "root", zone: "top" },
            overlayRect: { x: 6, y: 6, width: 800, height: 200 },
          }}
        />
      </MotionProvider>,
    );
    const outerZone = screen.getByRole("region", {
      name: "Drop as a full-width row above the layout",
    });
    expect(outerZone.dataset.zone).toBe("top");
    expect(outerZone.dataset.outer).toBe("top");
    expect(outerZone.style.left).toBe("6px");
    expect(outerZone.style.height).toBe("200px");
    expect(outerZone.querySelector("svg")).toBeNull();
  });

  test("cross-fades a fresh overlay node per zone without layout morphing when reduced motion is enabled", () => {
    setReducedMotion(true);
    const base: ActivePaneDrag = {
      paneId: "p-left",
      title: "Codex review",
      agent: "Codex",
      pointer: { x: 240, y: 120 },
      zone: { paneId: "p-right", zone: "left" },
      overlayRect: { x: 409, y: 12, width: 191, height: 576 },
    };

    const { rerender } = renderOverlay(base);
    const leftZone = screen.getByRole("region", { name: "Drop to the left of this pane" });

    rerender(
      <MotionProvider skipAnimations>
        <PaneDragOverlay
          active={{
            ...base,
            zone: { paneId: "p-right", zone: "right" },
            overlayRect: { x: 606, y: 12, width: 191, height: 576 },
          }}
        />
      </MotionProvider>,
    );
    const rightZone = screen.getByRole("region", { name: "Drop to the right of this pane" });
    expect(rightZone).not.toBe(leftZone);
    expect(rightZone.dataset.zone).toBe("right");
    setReducedMotion(false);
  });

  test("renders ghost label with title and hides everything when drag is inactive", () => {
    setReducedMotion(false);
    const { rerender } = renderOverlay({
      paneId: "p-left",
      title: "Codex review",
      agent: "Codex",
      pointer: { x: 100, y: 200 },
      zone: null,
      overlayRect: null,
    });
    expect(screen.getByRole("img", { name: "Codex review" })).toHaveTextContent("Codex review");
    expect(screen.queryByRole("region")).toBeNull();

    rerender(
      <MotionProvider skipAnimations>
        <PaneDragOverlay active={null} />
      </MotionProvider>,
    );
    expect(screen.queryByRole("img", { name: "Codex review" })).toBeNull();
    expect(screen.queryByRole("region")).toBeNull();
  });

  test("uses snappy spring for layout and fast transition for opacity and reduced-motion cross-fade (Decision 0082)", () => {
    expect(dropZoneTransition(false)).toEqual({
      layout: transitions.spring,
      opacity: transitions.fast,
    });
    expect(dropZoneTransition(true)).toBe(transitions.fast);
  });
});
