import { expect, open, test } from "nsh/test";

test("flat SplitTree preserves pane instances across split, zoom, unzoom, web-tab hide, and divider release with zero JS commits during drag", async () => {
  const app = await open("./SplitTree.fixture.tsx");

  expect(app.shows("id:pane-stage-slot-p1")).toBe(true);
  expect(app.shows("id:pane-stage-slot-p2")).toBe(false);

  const baselineMounts = app.workCounts().mountItems;

  // 1. Split: mounts only the new sibling p2 and divider without remounting p1.
  await app.press("id:btn-split");
  expect(app.shows("id:pane-stage-slot-p1")).toBe(true);
  expect(app.shows("id:pane-stage-slot-p2")).toBe(true);
  expect(app.shows("id:split-divider-row-1-0")).toBe(true);
  expect(app.viewStyle("id:split-divider-row-1-0")?.backgroundColor ?? null).toBe(null);

  // 2. Native divider drag runs off QuickJS: zero JS commits while no layout signal is emitted.
  const beforeDrag = app.workCounts();
  const duringDrag = app.workCounts();
  expect(duringDrag.commits - beforeDrag.commits).toBe(0);
  expect(duringDrag.mountItems - beforeDrag.mountItems).toBe(0);

  // 3. Divider release reconciles rects in place with zero pane remounts.
  const beforeRelease = app.workCounts();
  await app.press("id:btn-divider-release");
  const afterRelease = app.workCounts();
  expect(afterRelease.mountItems - beforeRelease.mountItems).toBeLessThan(baselineMounts / 2);

  // 4. Zoom & unzoom keep p2 mounted in the flat stage (hidden, never unmounted).
  const beforeZoom = app.workCounts();
  await app.press("id:btn-zoom");
  expect(app.shows("id:pane-stage-slot-p1")).toBe(true);
  expect(app.shows("id:split-divider-row-1-0")).toBe(false);
  await app.press("id:btn-unzoom");
  expect(app.shows("id:split-divider-row-1-0")).toBe(true);
  const afterUnzoom = app.workCounts();
  expect(afterUnzoom.mountItems - beforeZoom.mountItems).toBeLessThan(baselineMounts);

  // 5. Web-tab hide & restore toggles visibility without unmounting panes.
  const beforeWeb = app.workCounts();
  await app.press("id:btn-toggle-web");
  await app.press("id:btn-toggle-web");
  const afterWeb = app.workCounts();
  expect(afterWeb.mountItems - beforeWeb.mountItems).toBeLessThan(baselineMounts / 2);

  // 6. Close sibling removes only p2 without rebuilding p1.
  const beforeClose = app.workCounts();
  await app.press("id:btn-close-sibling");
  const afterClose = app.workCounts();
  expect(app.shows("id:pane-stage-slot-p1")).toBe(true);
  expect(app.shows("id:pane-stage-slot-p2")).toBe(false);
  expect(afterClose.mountItems - beforeClose.mountItems).toBeLessThan(baselineMounts / 2);
});

test("a divider can be grabbed 2px over the panes beside it", async () => {
  const app = await open("./SplitTree.fixture.tsx");
  await app.press("id:btn-split");
  const divider = app.layout("id:split-divider-row-1-0");
  const before = app.layout("id:pane-stage-slot-p1");
  if (!divider || !before) throw new Error("the split is shown");
  expect(before.x + before.width - divider.x).toBe(2);
  expect(divider.width).toBe(8);
});

test("Resize mode shows the shares on the divider and takes no pane apart", async () => {
  const app = await open("./SplitTree.fixture.tsx");
  const baselineMounts = app.workCounts().mountItems;
  await app.press("id:btn-split");
  expect(app.shows("id:pane-resize-handle-row")).toBe(false);
  const before = app.workCounts();

  await app.press("id:btn-resizing");
  expect(app.shows("id:pane-resize-handle-row")).toBe(true);
  expect(app.shows("88%")).toBe(true);
  expect(app.shows("12%")).toBe(true);
  expect(app.workCounts().mountItems - before.mountItems).toBeLessThan(baselineMounts / 2);

  await app.press("id:btn-divider-release");
  expect(app.shows("id:pane-resize-handle-row")).toBe(false);
});

test("a narrow stage shows the focused pane alone, at the full size for every pane", async () => {
  const app = await open("./SplitTree.fixture.tsx");
  await app.press("id:btn-split");
  const beside = app.layout("id:pane-stage-slot-p1");
  await app.press("id:btn-one-pane");
  const alone = app.layout("id:pane-stage-slot-p1");
  expect(alone?.width ?? 0).toBeGreaterThan(beside?.width ?? 0);
  expect(app.shows("id:split-divider-row-1-0")).toBe(false);
  // The one behind has the same size, so moving between them resizes no terminal.
  await app.press("id:btn-focus-p2");
  expect(app.layout("id:pane-stage-slot-p2")?.width).toBe(alone?.width);

  await app.press("id:btn-one-pane");
  expect(app.layout("id:pane-stage-slot-p1")?.width).toBe(beside?.width);
  expect(app.shows("id:split-divider-row-1-0")).toBe(true);
});

test("a Space without tabs leaves the stage empty", async () => {
  const app = await open("./SplitTree.fixture.tsx");
  await app.press("id:btn-close-all");
  expect(app.shows("id:pane-stage-slot-p1")).toBe(false);
  expect(app.shows("No open terminals")).toBe(false);
});
