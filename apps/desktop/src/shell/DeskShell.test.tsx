import { expect, open, test } from "nsh/test";

import {
  FILES_MIN_WIDTH,
  FILES_WIDTH,
  resolveNarrowWindowLayout,
  resolveWorkArea,
  RIGHT_RAIL_WIDTH,
  SIDEBAR_OPEN_WIDTH,
} from "./narrow-window.ts";

test("resolveNarrowWindowLayout enforces Decision 0159 breakpoints and auto-restore", () => {
  // >= 1080px with room for push (>= 480px stage): both sidebar and right rail dock inline.
  const wide = resolveNarrowWindowLayout({
    windowWidth: 1440,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: true,
  });
  expect(wide.sidebarMode).toBe("inline");
  expect(wide.rightRailMode).toBe("inline");
  expect(wide.sidebarInlineWidth).toBe(SIDEBAR_OPEN_WIDTH);
  expect(wide.rightRailInlineWidth).toBe(RIGHT_RAIL_WIDTH);
  expect(wide.stageWidth).toBe(1440 - SIDEBAR_OPEN_WIDTH - RIGHT_RAIL_WIDTH);
  expect(wide.onePane).toBe(false);

  // 820px..1079px: right rail ALWAYS degrades to overlay while sidebar stays inline.
  const medium = resolveNarrowWindowLayout({
    windowWidth: 1079,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: true,
  });
  expect(medium.sidebarMode).toBe("inline");
  expect(medium.sidebarAutoCollapsed).toBe(false);
  expect(medium.rightRailMode).toBe("overlay");
  expect(medium.rightRailInlineWidth).toBe(0);
  expect(medium.onePane).toBe(true);

  // < 820px: sidebar auto-collapses so main stage retains full window width.
  const narrow = resolveNarrowWindowLayout({
    windowWidth: 819,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: true,
  });
  expect(narrow.sidebarAutoCollapsed).toBe(true);
  expect(narrow.sidebarMode).toBe("collapsed");
  expect(narrow.sidebarInlineWidth).toBe(0);
  expect(narrow.rightRailMode).toBe("overlay");
  expect(narrow.stageWidth).toBe(819);

  // Manual toggle while narrow reveals sidebar as overlay without mutating userCollapsed.
  const narrowOverlay = resolveNarrowWindowLayout({
    windowWidth: 640,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: true,
    rightRailOpen: false,
  });
  expect(narrowOverlay.sidebarMode).toBe("overlay");
  expect(narrowOverlay.stageWidth).toBe(640);

  // Widening back to >= 820px auto-restores sidebar when user did not explicitly collapse it.
  const restored = resolveNarrowWindowLayout({
    windowWidth: 900,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: false,
  });
  expect(restored.sidebarAutoCollapsed).toBe(false);
  expect(restored.sidebarMode).toBe("inline");

  // Explicit user collapse stays collapsed even after widening back to >= 820px.
  const staysCollapsed = resolveNarrowWindowLayout({
    windowWidth: 1280,
    sidebarUserCollapsed: true,
    sidebarManualOverlayOpen: false,
    rightRailOpen: false,
  });
  expect(staysCollapsed.sidebarMode).toBe("collapsed");
});

test("Files keeps the width a person gave it, as far as the page can spare it", () => {
  const files = (windowWidth: number, filesWidth: number) =>
    resolveNarrowWindowLayout({
      windowWidth,
      sidebarUserCollapsed: false,
      sidebarManualOverlayOpen: false,
      rightRailOpen: true,
      filesWidth,
    });
  expect(files(1440, 400).filesWidth).toBe(400);
  expect(files(1440, 9000).filesWidth).toBe(480);
  expect(files(1440, 10).filesWidth).toBe(FILES_MIN_WIDTH);
  // A smaller window takes from the card first and keeps 480px of page.
  expect(files(1100, 480)).toMatchObject({
    rightRailMode: "inline",
    filesWidth: 348,
    stageWidth: 480,
  });
});

test("the panes start below the tabs, 8px from the other edges, and next to the open sidebar", () => {
  const size = { width: 1440, height: 900 };
  expect(resolveWorkArea({ ...size, sidebarInline: true })).toEqual({
    x: 264,
    y: 44,
    width: 1168,
    height: 848,
  });
  expect(
    resolveWorkArea({ ...size, sidebarInline: false, rightRailInlineWidth: RIGHT_RAIL_WIDTH }),
  ).toEqual({ x: 8, y: 44, width: 1152, height: 848 });
  expect(resolveWorkArea({ width: 200, height: 900, sidebarInline: true })).toBe(undefined);
});

test("a full Web page has the whole stage and draws its own cards on it", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });
  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  const shell = app.layout("id:desktop-shell-root");
  const page = () => app.layout("id:desk-web-surface-stage-host");

  // It reaches 8px over the empty padding of the sidebar, so its card starts where a pane does.
  expect(page()?.x).toBe(SIDEBAR_OPEN_WIDTH - 8);
  expect((page()?.x ?? 0) + (page()?.width ?? 0)).toBe((shell?.x ?? 0) + (shell?.width ?? 0));
  expect(page()?.y).toBe(shell?.y);
  expect(page()?.height).toBe(shell?.height);

  await app.press("id:workbench-sidebar-toggle");
  await app.waitUntil(() => page()?.x === shell?.x);
  expect(page()?.width).toBe(shell?.width);
});

test("a page behind the terminals keeps its size, so coming back moves nothing on it", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });
  const sizes = () => app.texts().find((text) => /^\d+x\d+/.test(text));
  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  const inFront = sizes();
  expect(inFront).toMatch(/^\d+x\d+$/);
  await app.press("id:btn-stage-workbench");
  await app.waitUntil(() => app.shows("Stage active"));
  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  expect(sizes()).toBe(inFront);
});

test("DeskShell says on the sidebar button that a mention waits, only while the sidebar is hidden", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });
  const dot = "id:workbench-sidebar-toggle-needs-you";
  await app.press("id:btn-no-agent-waits");
  await app.press("id:workbench-sidebar-toggle");
  await app.waitUntil(() => !app.shows("id:workbench-sidebar"));
  expect(app.shows(dot)).toBe(false);
  await app.press("id:btn-mention");
  await app.waitFor(dot);
  await app.press("id:workbench-sidebar-toggle");
  await app.waitFor("id:sidebar-tasks-dot");
  expect(app.shows(dot)).toBe(false);
});

test("the buttons at the top are level with the tabs, or stand in the title row of a page alone", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });
  const middle = (id: string) => {
    const box = app.layout(`id:${id}`);
    const shell = app.layout("id:desktop-shell-root");
    return box && shell ? box.y - shell.y + box.height / 2 : undefined;
  };
  const toggle = "workbench-sidebar-toggle";
  expect([toggle, "workbench-sidebar-search", "desk-tab-strip-host"].map(middle)).toEqual([
    22, 22, 22,
  ]);
  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  expect(middle(toggle)).toBe(22);

  // The title row of its card is 8px from the top and 44px high.
  await app.press(`id:${toggle}`);
  await app.waitUntil(() => middle(toggle) === 30);
  await app.press("id:btn-stage-workbench");
  await app.waitUntil(() => middle(toggle) === 22);
});

test("DeskShell keeps the sidebar and panes mounted across stage switches and collapses", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  expect(app.shows("id:desktop-shell-root")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  expect(app.shows("Workbench mounts: 1")).toBe(true);
  const stage = app.layout("id:desktop-workbench-stage-host");
  const shell = app.layout("id:desktop-shell-root");
  expect(stage?.x).toBe(SIDEBAR_OPEN_WIDTH);
  // The tabs are level with the window controls, and the cards start below them (decision 0263).
  const strip = app.layout("id:desk-tab-strip-host");
  expect((strip?.y ?? 0) - (shell?.y ?? 0)).toBe(0);
  expect((stage?.y ?? 0) - (shell?.y ?? 0)).toBe(44);
  expect(strip?.x).toBe(SIDEBAR_OPEN_WIDTH);

  const baselineMounts = app.workCounts().mountItems;
  const beforeCollapse = baselineMounts;
  await app.press("id:workbench-sidebar-toggle");
  await app.waitUntil(() => app.layout("id:desktop-workbench-stage-host")?.x === 8);
  // Hidden, yet mounted: opening it again does not build the list again.
  expect(app.shows("id:workbench-sidebar")).toBe(false);
  await app.press("id:workbench-sidebar-toggle");
  await app.waitFor("id:workbench-sidebar");
  expect(app.workCounts().mountItems - beforeCollapse).toBeLessThan(baselineMounts / 2);

  const beforeStageSwitch = app.workCounts().mountItems;
  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  expect(app.shows("Workbench mounts: 1")).toBe(false);
  await app.press("id:btn-stage-workbench");
  expect(app.shows("Workbench mounts: 1")).toBe(true);
  expect(app.workCounts().mountItems - beforeStageSwitch).toBeLessThan(baselineMounts / 2);

  // A Space without terminals keeps its tab strip, so there is a + (decision 0179).
  await app.press("id:btn-stage-empty-space");
  await app.waitFor("id:empty-work-empty-space");
  expect(app.shows("What’s next in sigo?")).toBe(true);
  expect(app.shows("id:desk-tab-strip-host")).toBe(true);
  expect(app.shows("Workbench mounts: 1")).toBe(false);

  await app.press("id:btn-stage-empty");
  await app.waitFor("Put your agents to work");
  expect(app.shows("id:desk-tab-strip-host")).toBe(false);
  await app.press("id:btn-stage-connecting");
  await app.waitFor("id:desk-state-loading");
  expect(app.shows("id:empty-work-no-space")).toBe(false);

  await app.press("id:btn-stage-core-lost");
  await app.waitFor("Your terminals do not answer");
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  await app.press("id:btn-stage-workbench");
  expect(app.shows("Workbench mounts: 1")).toBe(true);
});

test("Files is a card beside the panes, then over them, and the sidebar folds in a narrow window", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  await app.press("id:btn-toggle-files");
  await app.waitFor("id:desk-right-rail-inline");
  await app.press("id:btn-width-1079");
  await app.waitFor("id:desk-right-rail-overlay");
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  // A press beside it puts it away, and the veil goes with it.
  await app.press("id:desk-right-rail-veil");
  await app.waitUntil(() => !app.shows("id:desk-right-rail-overlay"));
  expect(app.shows("id:desk-right-rail-veil")).toBe(false);
  await app.press("id:btn-toggle-files");
  await app.waitFor("id:desk-right-rail-overlay");
  await app.press("id:btn-width-819");
  await app.waitUntil(() => !app.shows("id:workbench-sidebar"));

  await app.press("id:btn-width-1440");
  await app.waitFor("id:desk-right-rail-inline");
  await app.waitFor("id:workbench-sidebar");

  // Files belongs to the panes: a Web page hides it, and it comes back with them.
  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  expect(app.shows("id:desk-right-rail-inline")).toBe(false);
  await app.press("id:btn-stage-workbench");
  await app.waitFor("id:desk-right-rail-inline");
});

test("the left edge of Files resizes both cards live while dragging and remembers the width", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });
  await app.press("id:btn-width-1440");
  await app.press("id:btn-toggle-files");
  await app.waitFor("id:desk-right-rail-inline");
  const cardLayout = () => app.layout("id:desk-right-rail-card");
  const panesLayout = () => app.layout("id:desktop-workbench-stage-host");
  const card = () => cardLayout()?.width ?? 0;
  const panes = () => panesLayout()?.width ?? 0;
  const gap = () => {
    const p = panesLayout();
    const c = cardLayout();
    return p && c ? Math.round(c.x - (p.x + p.width)) : -1;
  };
  const [cardBefore, panesBefore] = [card(), panes()];
  expect(cardBefore).toBe(FILES_WIDTH);
  expect(gap()).toBe(8);

  // Mid-drag (before release): both Files and the panes resize together and keep the 8px gap.
  await app.dragAndHold("label:Resize Files", { x: -60, y: 0 });
  await app.waitUntil(() => card() === cardBefore + 60);
  expect(panes()).toBe(panesBefore - 60);
  expect(gap()).toBe(8);
  await app.drop();
  await app.waitUntil(() => card() === cardBefore + 60 && panes() === panesBefore - 60);
  expect(gap()).toBe(8);

  // It stays this wide when it is opened again, and stops before the page gets too small.
  await app.press("id:btn-toggle-files");
  await app.waitUntil(() => !app.shows("id:desk-right-rail-inline"));
  await app.press("id:btn-toggle-files");
  await app.waitFor("id:desk-right-rail-inline");
  expect(card()).toBe(cardBefore + 60);
  await app.drag("label:Resize Files", { x: 400, y: 0 });
  await app.waitUntil(() => card() === FILES_MIN_WIDTH);
  expect(gap()).toBe(8);
});

test("Files and Changes above the cards open the card, change its view and close it", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });
  const filled = () =>
    ["files", "changes"].filter((view) => app.viewStyle(`id:tab-${view}`)?.backgroundColor);

  await app.press("id:tab-changes");
  await app.waitFor("id:desk-right-rail-inline");
  expect(filled()).toEqual(["changes"]);
  await app.press("id:tab-files");
  expect(app.shows("id:desk-right-rail-inline")).toBe(true);
  expect(filled()).toEqual(["files"]);
  await app.press("id:tab-files");
  await app.waitUntil(() => !app.shows("id:desk-right-rail-inline"));
  expect(filled()).toEqual([]);
});

test("the sidebar command in a narrow window shows the sidebar without changing what is stored", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  await app.press("id:btn-width-819");
  await app.waitUntil(() => !app.shows("id:workbench-sidebar"));
  await app.press("id:btn-toggle-sidebar");
  await app.waitFor("id:workbench-sidebar");
  await app.press("id:btn-toggle-sidebar");
  await app.waitUntil(() => !app.shows("id:workbench-sidebar"));

  await app.press("id:btn-width-1440");
  await app.waitFor("id:workbench-sidebar");
  await app.press("id:btn-toggle-sidebar");
  await app.waitUntil(() => !app.shows("id:workbench-sidebar"));
});

test("a Web surface stays available during Workbench recovery", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  await app.press("id:btn-toggle-recovery");
  expect(app.shows("id:web-surface-host")).toBe(true);
  expect(app.shows("id:desktop-startup-recovery")).toBe(false);

  await app.press("id:btn-stage-workbench");
  await app.waitFor("id:desktop-startup-recovery");
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  await app.press("id:btn-toggle-recovery");
  await app.waitFor("Workbench mounts: 1");
});
