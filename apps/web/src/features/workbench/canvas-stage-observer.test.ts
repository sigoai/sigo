import { afterEach, describe, expect, test, vi } from "vitest";

import { CanvasStage, tabKey } from "./canvas-stage.ts";
import {
  createCardTree,
  createMockRenderer,
  createMockSurface,
  paneChrome,
  stubBox,
} from "./testing/canvas-stage-helpers.ts";

describe("CanvasStage foreground-scoped DOM observers", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("binds DOM observers and live relayout measurements only to the presented tab while preserving background presize", async () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    stubBox(host, { width: 800, height: 600 });

    const fg = createCardTree({
      space: "space-1",
      tab: "tab-fg",
      pane: "pane-fg",
      chrome: "",
      radius: "12px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 32, width: 788, height: 556 },
    });
    const fgHeader = document.createElement("header");
    fgHeader.dataset.slot = "pane-card-head";
    const fgTitle = document.createElement("span");
    fgTitle.textContent = "Foreground initial";
    fgHeader.append(fgTitle);
    fg.card.prepend(fgHeader);
    stubBox(fgHeader, { left: 0, top: 0, width: 788, height: 32 });

    const bg = createCardTree({
      space: "space-2",
      tab: "tab-bg",
      pane: "pane-bg",
      chrome: "",
      radius: "12px",
      hidden: true,
    });
    const bgHeader = document.createElement("header");
    bgHeader.dataset.slot = "pane-card-head";
    const bgTitle = document.createElement("span");
    bgTitle.textContent = "Background initial";
    bgHeader.append(bgTitle);
    bg.card.prepend(bgHeader);
    stubBox(bgHeader, { left: 0, top: 0, width: 0, height: 0 });

    host.append(fg.tree, bg.tree);
    document.body.append(host);

    const fgRenderer = createMockRenderer();
    const bgRenderer = createMockRenderer();
    const { surface, frames } = createMockSurface(fgRenderer);
    const stage = new CanvasStage(host, surface);

    const keyFg = tabKey("space-1", "tab-fg");
    const keyBg = tabKey("space-2", "tab-bg");
    const bgGrids: Array<{ cols: number; rows: number }> = [];
    const bgPresizes: Array<{ cols: number; rows: number }> = [];

    stage.setTab(keyFg, {
      element: fg.tree,
      root: { type: "block", id: "pane-fg", content: { terminal: "t-fg" } },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(keyFg, "pane-fg", fg.leaf);
    stage.registerPane({
      renderer: fgRenderer,
      viewport: fg.viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: vi.fn(),
    });

    stage.setTab(keyBg, {
      element: bg.tree,
      root: { type: "block", id: "pane-bg", content: { terminal: "t-bg" } },
      expanded: undefined,
      presented: false,
    });
    stage.registerLeaf(keyBg, "pane-bg", bg.leaf);
    stage.registerPane({
      renderer: bgRenderer,
      viewport: bg.viewport,
      cell: () => ({ width: 0, height: 0 }),
      onGrid: (grid) => bgGrids.push(grid),
      onPresented: (presented) => {
        if (presented) {
          stubBox(bg.leaf, { width: 788, height: 588 });
          stubBox(bgHeader, { left: 0, top: 0, width: 788, height: 32 });
          stubBox(bg.viewport, { left: 0, top: 32, width: 788, height: 556 });
        }
      },
      presize: (grid) => {
        bgPresizes.push(grid);
        return Promise.resolve();
      },
    });

    // Background pane still borrows insets + typical cell and runs PTY presize while hidden.
    expect(bgGrids.at(-1)).toEqual({ cols: 77, rows: 27 });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(bgPresizes).toEqual([{ cols: 77, rows: 27 }]);

    // Background title bar changes must NOT trigger foreground chrome repaints.
    frames.length = 0;
    stage.setPaneChrome(keyBg, "pane-bg", paneChrome("Background mutated"));
    expect(frames).toHaveLength(0);

    // Foreground title bar changes DO trigger a chrome repaint; republishing identical content does not.
    stage.setPaneChrome(keyFg, "pane-fg", paneChrome("Foreground mutated"));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.titleBars?.map((bar) => bar.chrome.title)).toEqual(["Foreground mutated"]);
    stage.setPaneChrome(keyFg, "pane-fg", paneChrome("Foreground mutated"));
    expect(frames).toHaveLength(1);

    // Live DOM measurement during relayout(true) visits only the presented tab's viewport.
    const fgViewportBoxSpy = vi.spyOn(fg.viewport, "getBoundingClientRect");
    const bgViewportBoxSpy = vi.spyOn(bg.viewport, "getBoundingClientRect");
    fgViewportBoxSpy.mockClear();
    bgViewportBoxSpy.mockClear();
    stage.relayout(true);
    expect(fgViewportBoxSpy).toHaveBeenCalled();
    expect(bgViewportBoxSpy).not.toHaveBeenCalled();

    // Present background tab in place: attaches observers to keyBg and detaches them from keyFg before measurement/relayout.
    frames.length = 0;
    stage.present(keyBg);
    expect(bg.tree.hidden).toBe(false);
    expect(fg.tree.hidden).toBe(true);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.panes[0]?.renderer).toBe(bgRenderer);

    // Old foreground tab (now background) no longer triggers chrome repaints.
    frames.length = 0;
    stage.setPaneChrome(keyFg, "pane-fg", paneChrome("Old foreground mutated in background"));
    expect(frames).toHaveLength(0);

    // Newly presented tab triggers chrome repaints on title bar changes and owns live relayout measurement.
    stage.setPaneChrome(keyBg, "pane-bg", paneChrome("New foreground mutated"));
    expect(frames).toHaveLength(1);

    fgViewportBoxSpy.mockClear();
    bgViewportBoxSpy.mockClear();
    stage.relayout(true);
    expect(bgViewportBoxSpy).toHaveBeenCalled();
    expect(fgViewportBoxSpy).not.toHaveBeenCalled();

    stage.dispose();
  });
});

describe("CanvasStage hidden-layer parking and synchronous unpark (SIGO-462)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("starts parked when mounted inactive, skips layout and chrome on hidden resizes, and unparks synchronously in present() and setActive()", async () => {
    let stageWidth = 800;
    const host = document.createElement("div");
    vi.spyOn(host, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, stageWidth, 600),
    );
    const { tree, leaf, card, viewport } = createCardTree({
      space: "machine-space",
      tab: "machine-tab",
      pane: "machine-pane",
      chrome: "",
      radius: "12px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 32, width: 788, height: 556 },
    });
    const header = document.createElement("header");
    header.dataset.slot = "pane-card-head";
    const title = document.createElement("span");
    title.textContent = "Remote shell";
    header.append(title);
    card.prepend(header);
    stubBox(header, { left: 0, top: 0, width: 788, height: 32 });
    host.append(tree);
    document.body.append(host);

    const renderer = createMockRenderer();
    const { surface, frames, parkedHistory, isParked } = createMockSurface(renderer);

    // Mount initially in a hidden workbench layer (`windowRole === "hidden"`).
    const stage = new CanvasStage(host, surface, { active: false });
    expect(isParked()).toBe(true);
    expect(parkedHistory).toEqual([true]);

    const key = tabKey("machine-space", "machine-tab");
    const grids: Array<{ cols: number; rows: number }> = [];
    const presentedEvents: boolean[] = [];
    const callOrder: string[] = [];

    const origSetParked = surface.setParked.bind(surface);
    surface.setParked = (next) => {
      callOrder.push(`setParked:${String(next)}`);
      origSetParked(next);
    };
    const origLayout = surface.layout.bind(surface);
    surface.layout = (frame) => {
      callOrder.push(
        `layout:${frame.width}x${frame.height}:panes=${frame.panes.length}:chrome=${frame.titleBars?.length ?? 0}`,
      );
      return origLayout(frame);
    };

    stage.setTab(key, {
      element: tree,
      root: { type: "block", id: "machine-pane", content: { terminal: "remote/t1" } },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(key, "machine-pane", leaf);
    stage.setPaneChrome(key, "machine-pane", paneChrome("Remote shell"));
    stage.registerPane({
      renderer,
      viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: (grid) => grids.push(grid),
      onPresented: (shown) => {
        presentedEvents.push(shown);
        callOrder.push(`onPresented:${String(shown)}`);
      },
    });

    // Hidden layer computes initial grid for local-vt without presenting to surface or snapshotting chrome.
    expect(grids.at(-1)).toEqual({ cols: 77, rows: 27 });
    expect(frames).toHaveLength(0);

    // Window expands and header mutates while layer stays hidden: zero surface layouts or chrome snapshots.
    stageWidth = 1000;
    window.dispatchEvent(new Event("resize"));
    stage.setPaneChrome(key, "machine-pane", paneChrome("Remote shell ready"));
    expect(frames).toHaveLength(0);
    expect(isParked()).toBe(true);

    // Clicking the Machine target Space calls `stage.present(key)` synchronously BEFORE React updates `windowRole` to `"active"`.
    callOrder.length = 0;
    stage.present(key);
    expect(isParked()).toBe(false);
    expect(presentedEvents).toEqual([true]);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.width).toBe(1000);
    expect(frames[0]?.panes).toHaveLength(1);
    expect(frames[0]?.titleBars?.map((bar) => bar.chrome.title)).toEqual(["Remote shell ready"]);
    expect(callOrder).toEqual([
      "setParked:false",
      "onPresented:true",
      "layout:1000x600:panes=1:chrome=1",
    ]);

    // React's post-commit `useLayoutEffect` calling `setActive(true)` is an idempotent no-op (no duplicate frame).
    stage.setActive(true);
    expect(frames).toHaveLength(1);

    // Switching back to another core calls `stage.setActive(false)`: drops foreground presentation and parks surface.
    stage.setActive(false);
    expect(isParked()).toBe(true);
    expect(presentedEvents).toEqual([true, false]);

    // Window resizes and header mutates while parked again: zero surface layouts.
    frames.length = 0;
    stageWidth = 1120;
    window.dispatchEvent(new Event("resize"));
    stage.setPaneChrome(key, "machine-pane", paneChrome("Remote shell background"));
    expect(frames).toHaveLength(0);

    // Returning via `setActive(true)` (e.g. closing standalone terminal page via Back navigation) unparks and draws fresh chrome synchronously.
    stage.setActive(true);
    expect(isParked()).toBe(false);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.width).toBe(1120);
    expect(frames[0]?.panes).toHaveLength(1);
    expect(frames[0]?.titleBars).toHaveLength(1);

    stage.dispose();
  });
});
