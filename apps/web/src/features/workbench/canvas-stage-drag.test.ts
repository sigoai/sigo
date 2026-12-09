import type { LayoutNode } from "@sigo/layout/contract";
import type {
  SurfaceLayout,
  TerminalRenderer,
  TerminalRendererSurface,
} from "@sigo/terminal-renderer/client";
import { afterEach, describe, expect, test, vi } from "vitest";

import { snapshotDragDim } from "./canvas-chrome.ts";
import { CanvasStage, tabKey } from "./canvas-stage.ts";

function createMockRenderer(): TerminalRenderer {
  return {
    attach: vi.fn(),
    configure: vi.fn(),
    overlay: vi.fn(),
    attachScreen: vi.fn(),
    putKittyImage: vi.fn(),
    status: Promise.resolve({ kind: "ready" }),
    whenRendered: () => Promise.reject(new Error("unused in unit test")),
    readText: () => Promise.resolve(""),
    observePresented: () => () => undefined,
    noteInput: vi.fn(),
    dispose: vi.fn(),
  };
}

function createMockSurface(defaultRenderer: TerminalRenderer) {
  const frames: SurfaceLayout[] = [];
  const images: Array<{ update: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }> = [];
  let seq = 0;
  const surface: TerminalRendererSurface = {
    attach: vi.fn(),
    setParked: vi.fn(),
    createRenderer: () => defaultRenderer,
    createImage: () => {
      const image = { update: vi.fn(), dispose: vi.fn() };
      images.push(image);
      return image;
    },
    layout: (frame) => {
      frames.push(frame);
      seq += 1;
      return seq;
    },
    whenPresented: () => Promise.resolve({ seq, drawMs: 0 }),
    dispose: vi.fn(),
  };
  return { surface, frames, images };
}

describe("CanvasStage drag geometry and dim wash (SIGO-436)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.style.removeProperty("--surface-ground");
    document.body.innerHTML = "";
  });

  test("tabGeometry returns pane rects and inner layout bounds from the layout engine", () => {
    const host = document.createElement("div");
    vi.spyOn(host, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, 600));
    const tree = document.createElement("div");
    tree.style.setProperty("--pane-gap", "6px");
    host.append(tree);
    document.body.append(host);

    const { surface } = createMockSurface(createMockRenderer());
    const stage = new CanvasStage(host, surface);
    const key = tabKey("sp-1", "tb-1");
    const root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [
        { id: "p-left", type: "block", content: { terminal: "t1" } },
        { id: "p-right", type: "block", content: { terminal: "t2" } },
      ],
    };
    stage.setTab(key, { element: tree, root, expanded: undefined, presented: true });

    const geometry = stage.tabGeometry(key);
    expect(geometry).toBeDefined();
    expect(geometry?.layout).toEqual({ x: 6, y: 6, width: 788, height: 588 });
    expect(geometry?.panes.get("p-left")).toEqual(stage.paneRect(key, "p-left"));
    expect(geometry?.panes.get("p-right")).toEqual(stage.paneRect(key, "p-right"));

    stage.dispose();
  });

  test("snapshotDragDim builds a 55% surface-ground wash using card corner radius", () => {
    document.documentElement.style.setProperty("--surface-ground", "rgb(5, 5, 7)");
    const leaf = document.createElement("div");
    const card = document.createElement("section");
    card.dataset.slot = "pane-card";
    card.style.borderRadius = "16px";
    leaf.append(card);
    document.body.append(leaf);

    const snapshot = snapshotDragDim({ width: 391, height: 588 }, leaf);
    expect(snapshot).toEqual({
      width: 391,
      height: 588,
      offsetX: 0,
      offsetY: 0,
      ops: [
        {
          kind: "box",
          x: 0,
          y: 0,
          width: 391,
          height: 588,
          radius: 16,
          fill: "rgb(5, 5, 7)",
          stroke: undefined,
          strokeWidth: 0,
          alpha: 0.55,
        },
      ],
    });
  });

  test("setDimmedPane paints a ChromeImage over the dimmed pane and disposes it when cleared", () => {
    document.documentElement.style.setProperty("--surface-ground", "rgb(5, 5, 7)");
    const host = document.createElement("div");
    vi.spyOn(host, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, 600));
    const tree = document.createElement("div");
    const leaf = document.createElement("div");
    leaf.dataset.layoutPane = "p-left";
    const card = document.createElement("section");
    card.dataset.slot = "pane-card";
    card.style.borderRadius = "16px";
    leaf.append(card);
    tree.append(leaf);
    host.append(tree);
    document.body.append(host);

    const { surface, frames, images } = createMockSurface(createMockRenderer());
    const stage = new CanvasStage(host, surface);
    const key = tabKey("sp-1", "tb-1");
    stage.setTab(key, {
      element: tree,
      root: {
        id: "tb-1",
        type: "row",
        children: [
          { id: "p-left", type: "block", content: { terminal: "t1" } },
          { id: "p-right", type: "block", content: { terminal: "t2" } },
        ],
      },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(key, "p-left", leaf);

    frames.length = 0;
    stage.setDimmedPane(key, "p-left");
    expect(frames).toHaveLength(1);
    expect(frames[0]?.chrome).toHaveLength(1);
    expect(images).toHaveLength(1);

    // Repeating with same pane is a no-op.
    stage.setDimmedPane(key, "p-left");
    expect(frames).toHaveLength(1);

    // Clearing removes and disposes the dim ChromeImage.
    stage.setDimmedPane(key, undefined);
    expect(frames).toHaveLength(2);
    expect(frames[1]?.chrome).toHaveLength(0);
    expect(images[0]?.dispose).toHaveBeenCalledTimes(1);

    stage.dispose();
  });
});
