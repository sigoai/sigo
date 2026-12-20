import { expect, open, test } from "nsh/test";

test("Settings opens from the workbench and keyboard, remembers the section, and closes independently", async () => {
  const app = await open("../../App.tsx", { platform: "macos" });
  await app.waitFor("id:desk-sidebar-settings-button");
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desk-settings-page-general");
  expect(app.windowIds()).toEqual(["main", "settings"]);
  expect(app.window("settings").state()?.contentBounds.size).toEqual({ width: 740, height: 570 });

  await app.press("id:desk-settings-nav-terminal");
  await app.waitFor("id:desk-settings-page-terminal");
  await app.window("settings").pressClose();
  expect(app.windowIds()).toEqual(["main"]);

  await app.keyboard.press("mod+,");
  await app.waitFor("id:desk-settings-page-terminal");
  expect(app.windowIds()).toEqual(["main", "settings"]);
  await app.keyboard.press("mod+,");
  expect(app.windowIds()).toEqual(["main", "settings"]);

  await app.keyboard.press("mod+w");
  await app.waitUntil(() => app.window("settings").state() === null);
  expect(app.windowIds()).toEqual(["main"]);
});

test("Settings scrolls the entire shortcut list while keeping its sidebar and heading in place", async () => {
  const app = await open("../../App.tsx", { platform: "macos" });
  await app.waitFor("id:desk-sidebar-settings-button");
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desk-settings-content");
  await app.press("id:desk-settings-nav-shortcuts");
  await app.waitFor("id:desk-settings-page-shortcuts");
  const sidebar = app.layout("id:desk-settings-sidebar");
  const heading = app.layout("id:desk-settings-header");
  const firstRow = app.layout("id:keyboard-row-settings");
  expect(sidebar).not.toBe(null);
  expect(heading).not.toBe(null);
  expect(firstRow).not.toBe(null);
  await app.scroll("id:desk-settings-dialog-scroll", 10000);
  expect(app.shows("Backup and restore")).toBe(true);
  expect(app.layout("id:desk-settings-sidebar")).toEqual(sidebar);
  expect(app.layout("id:desk-settings-header")).toEqual(heading);
  expect(app.layout("id:keyboard-row-settings")).not.toEqual(firstRow);
});

test("Terminal preferences are applied in Settings and remain when the same window reopens", async () => {
  const app = await open("../../App.tsx", { platform: "macos" });
  await app.waitFor("id:desk-sidebar-settings-button");
  await app.press("id:desk-sidebar-settings-button");
  await app.press("id:desk-settings-nav-terminal");
  await app.waitFor("id:terminal-font-reset");
  await app.press("id:terminal-font-reset");
  await app.waitFor("14 px");
  await app.press("id:terminal-font-increase");
  await app.waitFor("16 px");
  await app.window("settings").pressClose();
  await app.keyboard.press("mod+,");
  await app.waitFor("id:desk-settings-page-terminal");
  expect(app.shows("16 px")).toBe(true);
  await app.press("id:terminal-font-reset");
});
