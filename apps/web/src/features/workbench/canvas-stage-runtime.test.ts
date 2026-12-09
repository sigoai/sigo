import type { LayoutNode } from "@sigo/layout/contract";
import type {
  SurfaceLayout,
  TerminalRenderer,
  TerminalRendererSurface,
} from "@sigo/terminal-renderer/client";
import { afterEach, describe, expect, test, vi } from "vitest";

import { CanvasStage, tabKey } from "./canvas-stage.ts";

// ADR-0049 decision 1: background Tabs are laid out from runtime topology without any DOM; only the shell Tab mounts cards.

function box(element: HTMLElement, rect: { top?: number; width: number; height: number }) {
  vi.spyOn(element, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, rect.top ?? 0, rect.width, rect.height),
  );
  Object.defineProperties(element, {
    clientWidth: { value: rect.width, configurable: true },
    clientHeight: { value: rect.height, configurable: true },
  });
}

function renderer(): TerminalRenderer {
  return {
    attach: vi.fn(),
    configure: vi.fn(),
    overlay: vi.fn(),
    attachScreen: vi.fn(),
    putKittyImage: vi.fn(),
    status: Promise.resolve({ kind: "ready" }),
    whenRendered: () => Promise.reject(new Error("unused")),
    readText: () => Promise.resolve(""),
    observePresented: () => () => undefined,
    noteInput: vi.fn(),
    dispose: vi.fn(),
  };
}

function surface() {
  const frames: SurfaceLayout[] = [];
  const value: TerminalRendererSurface = {
    attach: vi.fn(),
    setParked: vi.fn(),
    createRenderer: () => renderer(),
    setChromeTokens: vi.fn(),
    layout: (frame) => frames.push(frame),
    whenPresented: () => Promise.resolve({ seq: 0, drawMs: 0 }),
    dispose: vi.fn(),
  };
  return { value, frames };
}

const block = (id: string): LayoutNode => ({ type: "block", id, content: { terminal: id } });

/** A shell Tab card tree whose single pane viewport sits 32px under the card's title bar. */
function shellTab(space: string, tab: string, pane: string) {
  const tree = document.createElement("div");
  tree.dataset.sceneSpace = space;
  tree.dataset.sceneTab = tab;
  const leaf = document.createElement("div");
  leaf.dataset.layoutPane = pane;
  box(leaf, { width: 788, height: 588 });
  const card = document.createElement("section");
  card.dataset.slot = "pane-card";
  card.dataset.paneChrome = "";
  const viewport = document.createElement("div");
  viewport.className = "terminal-viewport";
  box(viewport, { top: 32, width: 788, height: 556 });
  card.append(viewport);
  leaf.append(card);
  tree.append(leaf);
  return { tree, leaf, viewport };
}

function fixture() {
  const host = document.createElement("div");
  box(host, { width: 800, height: 600 });
  const shown = shellTab("s1", "t1", "p1");
  host.append(shown.tree);
  document.body.append(host);
  const { value, frames } = surface();
  const stage = new CanvasStage(host, value);
  const shownKey = tabKey("s1", "t1");
  stage.setTab(shownKey, {
    element: shown.tree,
    root: block("p1"),
    expanded: undefined,
    presented: true,
  });
  stage.registerLeaf(shownKey, "p1", shown.leaf);
  const shownGrid = vi.fn();
  const shownRenderer = renderer();
  stage.registerPane({
    renderer: shownRenderer,
    viewport: shown.viewport,
    cell: () => ({ width: 10, height: 20 }),
    onGrid: shownGrid,
  });
  return { host, stage, frames, shown, shownKey, shownGrid, shownRenderer };
}

describe("CanvasStage runtime-owned background Tabs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("lays out a background Tab with no DOM and reports its pane grid without drawing it", () => {
    const { stage, frames, shownGrid } = fixture();
    const hiddenKey = tabKey("s2", "t2");
    const onGrid = vi.fn();
    const hiddenRenderer = renderer();
    stage.setBackgroundTabs(new Map([[hiddenKey, block("p2")]]));
    stage.registerPane({
      position: { tab: hiddenKey, pane: "p2" },
      renderer: hiddenRenderer,
      cell: () => ({ width: 0, height: 0 }),
      onGrid,
    });
    // Same single-pane tree and chrome as the shown Tab: the background pane gets the same grid (borrowed insets and cell).
    expect(onGrid).toHaveBeenCalledWith(shownGrid.mock.lastCall?.[0]);
    expect(stage.predictGrid({ tab: hiddenKey, pane: "p2" })).toEqual(shownGrid.mock.lastCall?.[0]);
    expect(frames.at(-1)?.panes.map((pane) => pane.renderer)).not.toContain(hiddenRenderer);
    stage.dispose();
  });

  test("keeps a shell Tab laid out in the background after its DOM unmounts while the runtime still lists it", () => {
    const { stage, frames, shownKey, shownGrid, shownRenderer } = fixture();
    stage.setBackgroundTabs(new Map([[shownKey, block("p1")]]));
    shownGrid.mockClear();
    stage.removeTab(shownKey);
    stage.relayout();
    expect(shownGrid).toHaveBeenCalled();
    expect(frames.at(-1)?.panes.map((pane) => pane.renderer)).not.toContain(shownRenderer);
    // Dropped from topology as well: no longer laid out.
    stage.setBackgroundTabs(new Map());
    shownGrid.mockClear();
    stage.relayout();
    expect(shownGrid).not.toHaveBeenCalled();
    stage.dispose();
  });

  test("draws a position-registered pane in the same task its shell Tab mounts and presents", () => {
    const { host, stage, frames, shownKey } = fixture();
    const nextKey = tabKey("s2", "t2");
    const paneRenderer = renderer();
    stage.setBackgroundTabs(
      new Map([
        [nextKey, block("p2")],
        [shownKey, block("p1")],
      ]),
    );
    stage.registerPane({
      position: { tab: nextKey, pane: "p2" },
      renderer: paneRenderer,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: vi.fn(),
    });
    // Shell switch: the old Tab unmounts, the new Tab's cards mount and adopt their viewports, then the Tab presents.
    stage.removeTab(shownKey);
    const next = shellTab("s2", "t2", "p2");
    host.append(next.tree);
    stage.registerLeaf(nextKey, "p2", next.leaf);
    stage.setPaneViewport(nextKey, "p2", next.viewport);
    stage.setTab(nextKey, {
      element: next.tree,
      root: block("p2"),
      expanded: undefined,
      presented: true,
    });
    const drawn = frames.at(-1)?.panes ?? [];
    expect(drawn.map((pane) => pane.renderer)).toEqual([paneRenderer]);
    expect(drawn[0]?.clip.y).toBeGreaterThanOrEqual(32);
    stage.dispose();
  });
});
