import { expect, open, test } from "nsh/test";

test("PaneChrome renders 3-state focus, real Inbox status, conditional Chat toggle, native menu probe, inline rename, in-pane bars, and isolated per-pane updates", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
  });

  // 1. Both panes mounted with 32px headers; p1 has chatAvailable=true, p2 has chatAvailable=false.
  expect(app.shows("id:pane-card-p1")).toBe(true);
  expect(app.shows("id:pane-card-p2")).toBe(true);
  expect(app.shows("id:pane-view-toggle-p1")).toBe(true);
  expect(app.shows("id:pane-view-toggle-p2")).toBe(false);

  // p2 starts unfocused + Needs you -> status dot + Waiting for reply bar with +2 more and Next.
  expect(app.shows("id:pane-status-attention-p2")).toBe(true);
  expect(app.shows("id:pane-waiting-bar-p2")).toBe(true);
  expect(app.shows("id:pane-waiting-remaining-p2")).toBe(true);
  expect(app.shows("id:pane-waiting-next-p2")).toBe(true);

  const initialMounts = app.workCounts().mountItems;

  // 2. Single-pane status update on p1 only updates p1 (no whole-tree rebuild, minimal mounts).
  const beforeStatus = app.workCounts();
  await app.press("id:btn-p1-in-progress");
  const afterStatus = app.workCounts();
  expect(app.shows("id:pane-status-active-p1")).toBe(true);
  expect(afterStatus.mountItems - beforeStatus.mountItems).toBeLessThan(initialMounts / 4);

  // Reduce Motion keeps In progress visible as static dot without crashing.
  await app.press("id:btn-reduced-motion");
  expect(app.shows("id:pane-status-active-p1")).toBe(true);
  await app.press("id:btn-reduced-motion");

  // 3. Single-pane focus switch between p1 and p2 does not remount panes or sibling surfaces.
  const beforeFocus = app.workCounts();
  await app.press("id:btn-focus-p2");
  const afterFocus = app.workCounts();
  expect(afterFocus.mountItems - beforeFocus.mountItems).toBeLessThan(initialMounts / 4);

  // 4. Native menu on p2 (remote machine vps-tokyo/t3) via `...` trigger records menu probe without inline DOM menu.
  await app.press("id:pane-menu-trigger-p2");
  expect(app.shows("id:pane-menu-p2")).toBe(false);
  await app.press("id:btn-inspect-menu");
  expect(app.shows("text:menu:pane-menu-p2")).toBe(true);
  expect(app.shows("Copy terminal ID (vps-tokyo/t3)")).toBe(true);
  expect(app.shows("text:view:no")).toBe(true);
  expect(app.shows("text:end:yes")).toBe(true);

  // 5. Right-click header on p1 opens native menu with View + Chat view items and Rename pane.
  await app.rightClick("id:pane-chrome-header-p1");
  await app.press("id:btn-inspect-menu");
  expect(app.shows("text:menu:pane-menu-p1")).toBe(true);
  expect(app.shows("text:view:yes")).toBe(true);
  expect(app.shows("text:end:yes")).toBe(true);

  // Trigger inline rename from native menu item selection.
  await app.press("id:btn-select-rename-menu");
  expect(app.shows("id:pane-rename-input-p1")).toBe(true);
  await app.keyboard.press("Escape");
  expect(app.shows("id:pane-rename-input-p1")).toBe(false);

  // 6. Drag grip (Decision 0082): appears only while the pointer is over the header, highlights
  // while the pointer is over the grip itself, and hides over the body. Headless viewStyle does not
  // report the open-hand cursor, so verify-desktop covers it.
  expect(app.shows("id:pane-drag-grip-p1")).toBe(false);
  await app.hover("id:pane-chrome-header-p1");
  expect(app.shows("id:pane-drag-grip-p1")).toBe(true);
  const restingGrip = app.viewStyle("id:pane-drag-grip-p1")?.backgroundColor;
  await app.hover("id:pane-drag-grip-p1");
  expect(app.shows("id:pane-drag-grip-p1")).toBe(true);
  expect(app.viewStyle("id:pane-drag-grip-p1")?.backgroundColor).toBe("#00000008"); // light fill-hover rgba(0,0,0,0.03)
  expect(app.viewStyle("id:pane-drag-grip-p1")?.backgroundColor).not.toBe(restingGrip);
  await app.hover("id:terminal-surface-slot-p1");
  expect(app.shows("id:pane-drag-grip-p1")).toBe(false);

  // 7. In-pane bars: Observing takeover, Other typed, File upload, Search bar, Scrollback pill, Exit bar, Offline bar.
  await app.press("id:btn-p1-observing");
  expect(app.shows("id:terminal-pane-observing-p1")).toBe(true);
  expect(app.shows("id:terminal-pane-take-control-p1")).toBe(true);
  await app.press("id:btn-p1-observing");

  await app.press("id:btn-p1-other-typed");
  expect(app.shows("id:pane-other-input-p1")).toBe(true);
  expect(app.shows("iPad Pro just typed")).toBe(true);

  await app.press("id:btn-p1-upload");
  expect(app.shows("id:pane-upload-bar-p1")).toBe(true);
  expect(app.shows("screenshot.png")).toBe(true);

  await app.press("id:btn-p1-search");
  expect(app.shows("id:terminal-search-p1")).toBe(true);
  expect(app.shows("id:terminal-search-prev-p1")).toBe(true);
  expect(app.shows("id:terminal-search-next-p1")).toBe(true);

  await app.press("id:btn-p1-scrollback");
  expect(app.shows("id:terminal-scroll-latest-p1")).toBe(true);

  await app.press("id:btn-p1-exited");
  expect(app.shows("id:pane-exit-bar-p1")).toBe(true);
  expect(app.shows("id:pane-exit-rerun-p1")).toBe(true);
  expect(app.shows("id:pane-exit-close-p1")).toBe(true);

  await app.press("id:btn-p1-offline");
  expect(app.shows("id:pane-offline-bar-p1")).toBe(true);
  expect(app.shows("id:pane-offline-retry-p1")).toBe(true);
});

test("mounted terminal panes share the card background across focus, solo, and appearance changes", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
    colorScheme: "dark",
  });
  function expectPaneColors(paneId: string, background: string, foreground: string) {
    expect(app.viewStyle(`id:pane-card-${paneId}`)?.backgroundColor).toBe(`${background}ff`);
    expect(app.nativeProps(`id:pane-surface-${paneId}`)).toMatchObject({
      name: "sigo.pane",
      props: { palette: { background, foreground } },
    });
  }

  // Programs see the focused surface in every card, so focus changes report nothing new.
  function expectReportedColors(background: string, foreground: string) {
    for (const paneId of ["p1", "p2"]) {
      expect(app.nativeProps(`id:pane-surface-${paneId}`)).toMatchObject({
        props: { defaultColors: { background, foreground } },
      });
    }
  }

  expectPaneColors("p1", "#1d1d23", "#D4D4D9");
  expectPaneColors("p2", "#15151a", "#D4D4D9");
  expectReportedColors("#1d1d23", "#D4D4D9");
  await app.press("id:btn-focus-p2");
  expectPaneColors("p1", "#15151a", "#D4D4D9");
  expectPaneColors("p2", "#1d1d23", "#D4D4D9");
  expectReportedColors("#1d1d23", "#D4D4D9");

  await app.setColorScheme("light");
  expectPaneColors("p1", "#f6f6f7", "#27272A");
  expectPaneColors("p2", "#ffffff", "#27272A");
  expectReportedColors("#ffffff", "#27272A");
  await app.press("id:btn-p1-solo");
  expectPaneColors("p1", "#ffffff", "#27272A");

  await app.setColorScheme("dark");
  expectPaneColors("p1", "#15151a", "#D4D4D9");

  // Colors chosen in Settings replace the card's, also in what programs are told.
  await app.press("id:btn-contrast-colors");
  await app.waitUntil(() =>
    JSON.stringify(app.nativeProps("id:pane-surface-p1")).includes("#000000"),
  );
  for (const paneId of ["p1", "p2"]) {
    expect(app.nativeProps(`id:pane-surface-${paneId}`)).toMatchObject({
      props: { palette: { background: "#000000", foreground: "#FFFFFF" } },
    });
  }
  expectReportedColors("#000000", "#FFFFFF");
});

test("terminal keyboard status follows attachment and control while preserving the terminal surface", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
  });
  const surface = "id:pane-surface-p1";
  const terminal = app.nativeProps(surface);
  const frame = app.layout(surface);
  const status = "id:terminal-pane-keyboard-status-p1";
  expect(app.shows(status)).toBe(false);

  for (const label of [
    "Waiting for terminal...",
    "Taking control...",
    "Waiting for terminal input...",
    "Reviewing output. Press Enter to resume input.",
  ]) {
    await app.press("id:btn-p1-keyboard-status");
    expect(app.shows(label)).toBe(true);
    expect(app.nativeProps(surface)).toEqual(terminal);
    expect(app.layout(surface)).toEqual(frame);
  }

  await app.press("id:btn-p1-keyboard-status");
  expect(app.shows(status)).toBe(false);
  expect(app.layout(surface)).toEqual(frame);
});

test("the top of terminal history says whether older output was dropped, clear of the other overlays", async () => {
  const app = await open("./PaneChrome.fixture.tsx", {
    width: 1120,
    height: 560,
    platform: "macos",
  });
  const notice = "id:terminal-history-boundary-p1";
  const bottomOf = (selector: string) => {
    const box = app.layout(selector);
    return box ? box.y + box.height : Number.NaN;
  };
  const surface = app.layout("id:pane-surface-p1");
  expect(app.shows(notice)).toBe(false);

  await app.press("id:btn-p1-history-earliest");
  expect(app.shows("Earliest available output")).toBe(true);
  expect(app.accessibility(notice)).toMatchObject({
    role: "status",
    name: "Earliest available output",
  });
  expect(app.layout("id:pane-surface-p1")).toEqual(surface);

  await app.press("id:btn-p1-history-trimmed");
  expect(app.shows("Earlier output exceeded retention limit")).toBe(true);
  expect(app.shows("Earliest available output")).toBe(false);

  // An open search bar and the keyboard status capsule stay readable above the notice.
  await app.press("id:btn-p1-search");
  expect(app.layout(notice)!.y).toBeGreaterThanOrEqual(bottomOf("id:terminal-search-p1"));
  await app.press("id:btn-p1-search");
  await app.press("id:btn-p1-keyboard-status");
  expect(app.shows("id:terminal-pane-keyboard-status-p1")).toBe(true);
  expect(app.layout(notice)!.y).toBeGreaterThanOrEqual(
    bottomOf("id:terminal-pane-keyboard-status-p1"),
  );

  // Leaving the top hides it, and so does a program on the alternate screen.
  await app.press("id:btn-p1-scrollback");
  expect(app.shows(notice)).toBe(false);
  await app.press("id:btn-p1-history-earliest");
  expect(app.shows(notice)).toBe(true);
  await app.press("id:btn-p1-alternate-screen");
  expect(app.shows(notice)).toBe(false);
  expect(app.shows("id:terminal-scroll-latest-p1")).toBe(false);
});
