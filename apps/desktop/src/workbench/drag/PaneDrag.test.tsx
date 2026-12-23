import { expect, open, test } from "nsh/test";

import { parseResolvedDropZone } from "./pane-drag-parse.ts";

test("the name drags its pane unless it is alone, zoomed or offline, one highlight serves every zone, and a layout change cancels", async () => {
  const app = await open("./PaneDrag.fixture.tsx", {
    width: 960,
    height: 360,
    platform: "macos",
  });

  // 1. The name is the handle (decision 0168).
  const drags = async () => {
    await app.dragAndHold("id:pane-title-button-p1", { x: 60, y: 80 });
    const ghost = app.shows("id:pane-drag-ghost");
    await app.drop();
    return ghost;
  };
  expect(await drags()).toBe(true);
  for (const state of ["solo", "zoom", "offline"]) {
    await app.press(`id:btn-toggle-${state}`);
    expect(await drags()).toBe(false);
    await app.press(`id:btn-toggle-${state}`);
  }

  // 2. Source dim wash and ghost capsule render cleanly.
  await app.press("id:btn-drag-source");
  expect(app.shows("id:pane-drag-source-dim-p1")).toBe(true);

  await app.press("id:btn-drag-ghost");
  expect(app.shows("id:pane-drag-source-dim-p1")).toBe(true);
  expect(app.shows("id:pane-drag-ghost-preview")).toBe(true);

  // 3. Single highlight layer reuse: morphing across all 6 drop zones never remounts the view.
  await app.press("id:btn-drop-left");
  expect(app.shows("id:pane-drop-highlight-overlay")).toBe(true);
  expect(app.shows("id:pane-drop-swap-icon")).toBe(false);
  expect(app.shows("text:hlMounts:1")).toBe(true);

  const beforeMorph = app.workCounts().mountItems;
  await app.press("id:btn-drop-right");
  await app.press("id:btn-drop-top");
  await app.press("id:btn-drop-bottom");
  await app.press("id:btn-drop-swap");
  expect(app.shows("id:pane-drop-swap-icon")).toBe(true);
  await app.press("id:btn-drop-outer");
  expect(app.shows("id:pane-drop-swap-icon")).toBe(false);
  const afterMorph = app.workCounts().mountItems;
  // Only in-place Frame/Style/AccessibilityLabel/LayoutAnimation batch items (~4 per transition).
  expect(afterMorph - beforeMorph).toBeLessThan(30);
  expect(app.shows("text:hlMounts:1")).toBe(true);

  // 4. 8px hysteresis via Rust/fallback drop-zone resolver.
  await app.press("id:btn-hysteresis");
  expect(app.shows("text:hyst:left->left->center")).toBe(true);

  // 5. A layout change from another device cancels the drag.
  await app.press("id:btn-start-session");
  expect(app.shows("text:active:p1")).toBe(true);
  await app.press("id:btn-bump-version");
  expect(app.shows("text:state:cancelled-conflict")).toBe(true);
  expect(app.shows("text:active:none")).toBe(true);
});

test("parseResolvedDropZone narrows native drop zone payloads and rejects malformed ones", () => {
  const rect = { x: 1, y: 2, width: 30, height: 40 };
  expect(
    parseResolvedDropZone(
      JSON.stringify({
        target: { kind: "pane", paneId: "p1", zone: "left" },
        highlightRect: rect,
        isSwap: false,
        isOuter: false,
      }),
    ),
  ).toEqual({
    target: { kind: "pane", paneId: "p1", zone: "left" },
    highlightRect: rect,
    isSwap: false,
    isOuter: false,
  });
  expect(
    parseResolvedDropZone(
      JSON.stringify({ target: { kind: "outer", zone: "center" }, highlightRect: rect }),
    ),
  ).toBe(null);
  expect(
    parseResolvedDropZone(
      JSON.stringify({ target: { kind: "tab", tabId: "t1" }, highlightRect: rect }),
    ),
  ).toBe(null);
  expect(parseResolvedDropZone("[]")).toBe(null);
});
