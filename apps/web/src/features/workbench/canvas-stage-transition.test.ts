import type { LayoutNode } from "@sigo/layout/contract";
import { afterEach, describe, expect, test, vi } from "vitest";

import { setSkipAnimationsInTests } from "../../ui/motion/testing.ts";
import { createTwoPaneFixture } from "./testing/canvas-stage-helpers.ts";

describe("CanvasStage.transitionPanes", () => {
  afterEach(() => {
    setSkipAnimationsInTests(true);
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("keeps synchronous relayout behavior unchanged when transitionPanes is not called", () => {
    const { stage, key, tree, a, b, frames, clearRecorded } = createTwoPaneFixture(818, 612);
    clearRecorded();

    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    stage.setTab(key, { element: tree, root: swappedRoot, expanded: undefined, presented: true });

    expect(frames).toHaveLength(1);
    expect(frames[0]?.panes.every((pane) => pane.scale === undefined)).toBe(true);
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);
    stage.dispose();
  });

  test("interpolates pane rects, header chrome, and content scale per frame, then reports grid once on settle", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);
    const { stage, key, a, b, frames, snapshotRects, clearRecorded } = createTwoPaneFixture(
      818,
      612,
    );
    const fromRects = snapshotRects();
    const fromA = fromRects.get("pane-a")!;
    const fromB = fromRects.get("pane-b")!;
    clearRecorded();

    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    const onComplete = vi.fn();
    stage.transitionPanes(key, fromRects, { root: swappedRoot, onComplete });

    // Frame 0 renders at the starting rects with zero grid reports.
    expect(frames).toHaveLength(1);
    expect(Number.parseFloat(a.leaf.style.left)).toBe(fromA.x);
    expect(Number.parseFloat(b.leaf.style.left)).toBe(fromB.x);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);
    expect(onComplete).not.toHaveBeenCalled();

    // Advance partway through the 300ms transition: panes are mid-flight, scaled, header chrome follows, still zero grid reports.
    await vi.advanceTimersByTimeAsync(150);
    expect(frames.length).toBeGreaterThan(2);
    const midFrame = frames.at(-1)!;
    const midPaneA = midFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const midPaneB = midFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(midPaneA.clip.x).toBeGreaterThan(fromA.x);
    expect(midPaneA.clip.x).toBeLessThan(fromB.x);
    expect(midPaneB.clip.x).toBeLessThan(fromB.x);
    expect(midPaneB.clip.x).toBeGreaterThan(fromA.x);
    // Pane A grew from 200px to 600px wide so scale.x > 1; Pane B shrank from 600px to 200px so scale.x < 1.
    expect(midPaneA.scale?.x).toBeGreaterThan(1);
    expect(midPaneB.scale?.x).toBeLessThan(1);
    // Header chrome moves with the interpolated pane rects.
    expect(midFrame.titleBars?.map((bar) => bar.rect.x)).toEqual(
      expect.arrayContaining([midPaneA.clip.x, midPaneB.clip.x]),
    );
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);
    expect(a.presizes).toEqual([]);
    expect(b.presizes).toEqual([]);

    // Finish the 300ms transition: settles at exact target rects with 1:1 scale and exactly one grid report per pane.
    await vi.advanceTimersByTimeAsync(300);
    expect(onComplete).toHaveBeenCalledTimes(1);
    const finalFrame = frames.at(-1)!;
    const finalPaneA = finalFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const finalPaneB = finalFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(finalPaneA.clip.x).toBe(fromB.x);
    expect(finalPaneB.clip.x).toBe(fromA.x);
    expect(finalPaneA.scale).toBeUndefined();
    expect(finalPaneB.scale).toBeUndefined();
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);
    expect(a.grids[0]).toEqual({ cols: 58, rows: 27 });
    expect(b.grids[0]).toEqual({ cols: 18, rows: 27 });

    stage.dispose();
  });

  test("interrupting an active transition continues from current interpolated rects and scale without jumping", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);
    const { stage, key, a, b, frames, initialRoot, snapshotRects, clearRecorded } =
      createTwoPaneFixture(818, 612);
    const fromRects = snapshotRects();
    const fromA = fromRects.get("pane-a")!;
    const fromB = fromRects.get("pane-b")!;
    clearRecorded();

    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    const firstComplete = vi.fn();
    stage.transitionPanes(key, fromRects, { root: swappedRoot, onComplete: firstComplete });

    await vi.advanceTimersByTimeAsync(120);
    const midFrame = frames.at(-1)!;
    const midPaneA = midFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const midPaneB = midFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(midPaneA.clip.x).toBeGreaterThan(fromA.x);
    expect(midPaneA.clip.x).toBeLessThan(fromB.x);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    // Interrupt mid-flight (e.g. rollback back to initialRoot): frame 0 of the new transition starts from the exact current interpolated rect and scale.
    const countBeforeInterrupt = frames.length;
    const secondComplete = vi.fn();
    stage.transitionPanes(key, snapshotRects(), { root: initialRoot, onComplete: secondComplete });

    expect(firstComplete).not.toHaveBeenCalled();
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    const resumeFrame = frames[countBeforeInterrupt]!;
    const resumePaneA = resumeFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const resumePaneB = resumeFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(resumePaneA.clip).toEqual(midPaneA.clip);
    expect(resumePaneB.clip).toEqual(midPaneB.clip);
    expect(resumePaneA.scale).toEqual(midPaneA.scale);
    expect(resumePaneB.scale).toEqual(midPaneB.scale);

    // Partway through rollback: pane A moves back toward its original x while grids stay deferred.
    await vi.advanceTimersByTimeAsync(120);
    const returnMid = frames.at(-1)!.panes.find((pane) => pane.renderer === a.renderer)!;
    expect(returnMid.clip.x).toBeLessThan(midPaneA.clip.x);
    expect(returnMid.clip.x).toBeGreaterThan(fromA.x);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    // Settle rollback: restores initial geometry, clears scale, and reports final grid exactly once per pane.
    await vi.advanceTimersByTimeAsync(300);
    expect(firstComplete).not.toHaveBeenCalled();
    expect(secondComplete).toHaveBeenCalledTimes(1);
    const settledFrame = frames.at(-1)!;
    const settledA = settledFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const settledB = settledFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(settledA.clip.x).toBe(fromA.x);
    expect(settledB.clip.x).toBe(fromB.x);
    expect(settledA.scale).toBeUndefined();
    expect(settledB.scale).toBeUndefined();
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);
    expect(a.grids[0]).toEqual({ cols: 18, rows: 27 });
    expect(b.grids[0]).toEqual({ cols: 58, rows: 27 });

    stage.dispose();
  });

  test("skips positional interpolation and settles immediately when prefers-reduced-motion matches", () => {
    setSkipAnimationsInTests(false);
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          onchange: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );

    const { stage, key, a, b, frames, snapshotRects, clearRecorded } = createTwoPaneFixture(
      818,
      612,
    );
    const fromRects = snapshotRects();
    const fromA = fromRects.get("pane-a")!;
    const fromB = fromRects.get("pane-b")!;
    clearRecorded();

    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    const onComplete = vi.fn();
    stage.transitionPanes(key, fromRects, { root: swappedRoot, onComplete });

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(1);
    const paneA = frames[0]!.panes.find((pane) => pane.renderer === a.renderer)!;
    const paneB = frames[0]!.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(paneA.clip.x).toBe(fromB.x);
    expect(paneB.clip.x).toBe(fromA.x);
    expect(paneA.scale).toBeUndefined();
    expect(paneB.scale).toBeUndefined();
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);

    stage.dispose();
  });

  test("sidebar deferral and pane transition deferral do not clobber each other", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);
    const { stage, key, a, b, initialRoot, snapshotRects, clearRecorded } = createTwoPaneFixture(
      818,
      612,
    );
    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };

    // Case 1: sidebar ends mid-transition -> transition keeps grids deferred until it settles.
    const from1 = snapshotRects();
    clearRecorded();
    stage.setGridDeferred(true);
    stage.transitionPanes(key, from1, { root: swappedRoot });
    await vi.advanceTimersByTimeAsync(100);
    stage.setGridDeferred(false);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    await vi.advanceTimersByTimeAsync(300);
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);

    // Case 2: transition settles while sidebar is still animating -> sidebar keeps grids deferred until setGridDeferred(false).
    const from2 = snapshotRects();
    clearRecorded();
    stage.setGridDeferred(true);
    stage.transitionPanes(key, from2, { root: initialRoot });
    await vi.advanceTimersByTimeAsync(400);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    stage.setGridDeferred(false);
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);

    stage.dispose();
  });

  test("stops active transitions cleanly on removeTab and dispose", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);

    // removeTab stops active animation without firing onComplete or stale grids.
    const first = createTwoPaneFixture(818, 612);
    const from1 = first.snapshotRects();
    first.clearRecorded();
    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    const onRemoveComplete = vi.fn();
    first.stage.transitionPanes(first.key, from1, {
      root: swappedRoot,
      onComplete: onRemoveComplete,
    });
    await vi.advanceTimersByTimeAsync(80);
    first.stage.removeTab(first.key);
    const framesAfterRemove = first.frames.length;
    await vi.advanceTimersByTimeAsync(400);
    expect(onRemoveComplete).not.toHaveBeenCalled();
    expect(first.frames).toHaveLength(framesAfterRemove);
    expect(first.a.grids).toEqual([]);
    first.stage.dispose();

    // dispose stops active animation without firing onComplete or drawing frames after disposal.
    const second = createTwoPaneFixture(818, 612);
    const from2 = second.snapshotRects();
    second.clearRecorded();
    const onDisposeComplete = vi.fn();
    second.stage.transitionPanes(second.key, from2, {
      root: swappedRoot,
      onComplete: onDisposeComplete,
    });
    await vi.advanceTimersByTimeAsync(80);
    second.stage.dispose();
    const framesAfterDispose = second.frames.length;
    await vi.advanceTimersByTimeAsync(400);
    expect(onDisposeComplete).not.toHaveBeenCalled();
    expect(second.frames).toHaveLength(framesAfterDispose);
    expect(second.a.grids).toEqual([]);
  });

  test("preserves transition deferral when setTab delivers an updated root mid-flight", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);
    const { stage, key, tree, a, b, snapshotRects, clearRecorded } = createTwoPaneFixture(818, 612);
    const fromRects = snapshotRects();
    clearRecorded();

    const predictedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    stage.transitionPanes(key, fromRects, { root: predictedRoot });

    await vi.advanceTimersByTimeAsync(100);
    // Authoritative server snapshot arrives with a fresh object reference mid-transition.
    const authoritativeRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    stage.setTab(key, {
      element: tree,
      root: authoritativeRoot,
      expanded: undefined,
      presented: true,
    });
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    await vi.advanceTimersByTimeAsync(300);
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);
    stage.dispose();
  });
});
