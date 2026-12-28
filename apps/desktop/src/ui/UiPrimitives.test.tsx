import { expect, open, test } from "nsh/test";

test("theme switching, tab switching, list updates, overlays, toasts, and menu wrappers work without whole-tree rebuild", async () => {
  const app = await open("./UiPrimitives.fixture.tsx");

  // Brand marks and initial state
  expect(app.shows("Sigo UI Fixture")).toBe(true);
  expect(app.shows("Active tab: overview")).toBe(true);
  expect(app.shows("id:brand-sigo")).toBe(true);
  expect(app.shows("id:brand-claude")).toBe(true);
  expect(app.shows("id:brand-codex")).toBe(true);
  expect(app.shows("id:brand-opencode")).toBe(true);
  expect(app.shows("id:brand-antigravity")).toBe(true);
  expect(app.shows("id:brand-pi")).toBe(true);

  const initialMountItems = app.workCounts().mountItems;

  // 1. Theme switch via setColorScheme() without whole-tree rebuild
  const beforeTheme = app.workCounts();
  await app.press("Theme: dark");
  const afterTheme = app.workCounts();
  expect(app.shows("Theme: light")).toBe(true);
  expect(afterTheme.mountItems - beforeTheme.mountItems).toBeLessThan(initialMountItems);

  // 2. Tab switching updates only active tab bindings, no whole-tree rebuild
  const beforeTab = app.workCounts();
  await app.press("Files");
  const afterTab = app.workCounts();
  expect(app.shows("Active tab: files")).toBe(true);
  expect(afterTab.mountItems - beforeTab.mountItems).toBeLessThan(initialMountItems / 2);

  // 3. List append mounts only the new item rather than rebuilding existing items
  const beforeList = app.workCounts();
  await app.press("id:append-row-btn");
  const afterList = app.workCounts();
  expect(app.shows("Workspace 4")).toBe(true);
  expect(afterList.mountItems - beforeList.mountItems).toBeLessThan(initialMountItems / 2);

  // 4. Dialog open & close without rebuilding underlying shell tree
  const beforeDialog = app.workCounts();
  await app.press("Open Dialog");
  expect(app.shows("Open Settings")).toBe(true);
  await app.press("Close Dialog");
  const afterDialog = app.workCounts();
  expect(afterDialog.mountItems - beforeDialog.mountItems).toBeLessThan(initialMountItems);

  // 5. Popover & Sheet open & close
  await app.press("Toggle Popover");
  expect(app.shows("Popover content ready")).toBe(true);
  await app.keyboard.press("Escape");
  expect(app.shows("Popover content ready")).toBe(false);

  await app.press("Open Sheet");
  expect(app.shows("Inspector Sheet")).toBe(true);
  await app.press("Close Sheet");

  // 6. Toast push via ToastManager wrapper
  await app.press("Show Toast");
  expect(app.shows("Pane closed")).toBe(true);

  // 7. Native popup menu probe + structural diff throttle
  await app.press("Open Menu");
  await app.press("Select Menu Item");
  await app.press("Sync App Menu");
  expect(app.shows("Menu action: split-right | Syncs: 1 | Last: fixture-create")).toBe(true);
});

test("a tooltip shows its words, not an empty bubble", async () => {
  const app = await open("./UiPrimitives.fixture.tsx", { platform: "macos" });
  expect(app.shows("text:Add row")).toBe(false);
  await app.hover("id:append-row-btn");
  await app.waitFor("text:Add row");
});

test("a row says its name again only while the name is cut off", async () => {
  const app = await open("./UiPrimitives.fixture.tsx", { platform: "macos" });
  const shown = (name: string) => app.count(`text:${name}`);
  await app.hover("id:name-cut");
  const measured = shown("A name that has no room here");
  await app.waitUntil(() => shown("A name that has no room here") > measured);

  // From one row to the next a tooltip comes at once, before the name is measured.
  await app.hover("id:name-fits");
  const fits = shown("Short name");
  await app.wait(1000);
  expect(shown("Short name")).toBe(fits);
  expect(shown("A name that has no room here")).toBe(1);
  await app.hover("id:name-cut");
  await app.waitUntil(() => shown("A name that has no room here") > measured);
});
