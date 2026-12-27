import { expect, open, test } from "nsh/test";

import { resolveStageDropZone } from "./pane-drag-model.ts";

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

test("the native drop query returns a typed target only over another pane", () => {
  const query = {
    stageWidth: 640,
    stageHeight: 320,
    stagePanes: [
      {
        paneId: "p1",
        x: 0,
        y: 0,
        width: 316,
        height: 320,
        visible: true,
        zoomed: false,
        alone: false,
      },
      {
        paneId: "p2",
        x: 324,
        y: 0,
        width: 316,
        height: 320,
        visible: true,
        zoomed: false,
        alone: false,
      },
    ],
    sourcePaneId: "p1",
    rootChildCount: 2,
    x: 480,
    y: 160,
    previous: null,
  };
  expect(resolveStageDropZone(query)?.target).toEqual({
    kind: "pane",
    paneId: "p2",
    zone: "center",
  });
  expect(resolveStageDropZone({ ...query, x: 150 })).toBe(null);
});
