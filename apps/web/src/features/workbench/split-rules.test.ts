// @vitest-environment node
import { readFile } from "node:fs/promises";

import type { LayoutNode } from "@sigo/layout/contract";
import { loadBindings, type Bindings } from "@sigo/terminal-engine/bindings";
import { beforeAll, expect, test, vi } from "vitest";

import { withSizes } from "./split-sizes.ts";

// The rules are tested in Rust (crates/sigo-layout-machine). These check what crosses to JavaScript.

let bindings: Bindings;
beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: URL | string) => {
    const bytes = await readFile(new URL(url));
    return new Response(bytes, { headers: { "Content-Type": "application/wasm" } });
  });
  bindings = await loadBindings();
  vi.unstubAllGlobals();
});

const pane = (id: string): LayoutNode => ({ id, type: "block", content: { terminal: id } });
const root: LayoutNode = {
  id: "outer",
  type: "row",
  children: [pane("a"), { id: "inner", type: "column", children: [pane("b"), pane("c")] }],
};

test("panes and dividers fill the tab with a gap between them", () => {
  const { panes, dividers } = bindings.solveSplits(JSON.stringify(root), 1008, 608);
  expect(panes).toEqual([
    { paneId: "a", rect: { x: 0, y: 0, width: 500, height: 608 } },
    { paneId: "b", rect: { x: 508, y: 0, width: 500, height: 300 } },
    { paneId: "c", rect: { x: 508, y: 308, width: 500, height: 300 } },
  ]);
  expect(
    dividers.map(({ splitId, axis, containerExtent, share }) => [
      splitId,
      axis,
      containerExtent,
      share,
    ]),
  ).toEqual([
    ["outer", "row", 1000, 0.5],
    ["inner", "column", 600, 0.5],
  ]);
});

test("a divider moves by the pointer and by steps, each from where it is shown", () => {
  const start = (from: LayoutNode) => bindings.DividerMove.start(JSON.stringify(from), "outer", 0);
  const drag = start(root);
  expect(drag?.sizes).toBeUndefined();
  drag?.moveBy(0.25);
  const sizes = drag?.sizes;
  if (!sizes) throw new Error("It did not move.");
  expect(sizes.sizes.map(({ weight }) => weight)).toEqual([1.5, 0.5]);

  // The next move starts before the computer has the last one.
  const shown = withSizes(root, sizes);
  const next = start(shown);
  next?.step(true);
  const [first, second] = next?.sizes?.sizes ?? [];
  expect(first?.weight).toBeCloseTo(1.6);
  expect(second?.weight).toBeCloseTo(0.4);
  expect(bindings.solveSplits(JSON.stringify(shown), 1008, 608).dividers[0]?.share).toBe(0.75);
  expect(bindings.DividerMove.start(JSON.stringify(root), "gone", 0)).toBeUndefined();
});

test("a dragged pane lands beside a pane, in its place, or along an edge", () => {
  const drop = (x: number, y: number) =>
    bindings.paneDrop(JSON.stringify(root), 1008, 608, "a", x, y)?.target;
  expect(drop(758, 150)).toEqual({ kind: "pane", paneId: "b", zone: "center" });
  expect(drop(540, 150)).toEqual({ kind: "pane", paneId: "b", zone: "left" });
  expect(drop(1000, 300)).toEqual({ kind: "outer", zone: "right" });
  expect(drop(250, 300), "over itself").toBeUndefined();
});
