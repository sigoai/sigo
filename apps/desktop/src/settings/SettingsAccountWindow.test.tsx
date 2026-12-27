import { expect, open, test } from "nsh/test";

test("Appearance changes both windows and remembers preferences when Settings reopens", async () => {
  const app = await open("../../App.tsx", { platform: "macos" });
  await app.waitFor("id:desktop-shell-root");
  await app.press("id:sidebar-settings");
  await app.press("id:desk-settings-nav-appearance");
  await app.waitFor("id:desk-settings-page-appearance");

  await app.press("id:desk-settings-theme-dark");
  const darkMain = app.viewStyle("id:desktop-shell-root")?.backgroundColor;
  const darkSettings = app.viewStyle("id:desk-settings-content")?.backgroundColor;
  expect(darkMain).toBeDefined();
  expect(darkSettings).toBeDefined();
  await app.press("id:desk-settings-theme-light");
  expect(app.viewStyle("id:desktop-shell-root")?.backgroundColor).not.toBe(darkMain);
  expect(app.viewStyle("id:desk-settings-content")?.backgroundColor).not.toBe(darkSettings);
  await app.press("id:desk-settings-compact");
  const light = app.viewStyle("id:desk-settings-theme-light")?.backgroundColor;
  const compact = app.viewStyle("id:desk-settings-compact")?.backgroundColor;

  await app.window("settings").pressClose();
  await app.keyboard.press("mod+,");
  await app.waitFor("id:desk-settings-page-appearance");
  expect(app.viewStyle("id:desk-settings-theme-light")?.backgroundColor).toBe(light);
  expect(app.viewStyle("id:desk-settings-compact")?.backgroundColor).toBe(compact);

  await app.press("id:desk-settings-nav-account");
  await app.waitFor("id:desktop-account-sign-in");
  expect(app.shows("id:desk-settings-account-plan")).toBe(false);
  await app.press("id:desk-settings-nav-models");
  await app.waitFor("id:desk-settings-page-models");

  // The sidebar opens a section in the same window.
  await app.press("id:sidebar-account-button");
  await app.waitFor("id:desktop-account-sign-in");
  expect(app.windowIds()).toEqual(["main", "settings"]);
  // The native side keeps the window open for the next test.
  await app.window("settings").pressClose();
});

test("the main window is out of focus only while Settings is in front of it", async () => {
  // The test files run at once and share what is stored, so the press below must not hide the
  // sidebar of the others.
  const app = await open("../../App.tsx", {
    platform: "macos",
    modules: { "sigo-native": { "SigoSidebarChrome.toggleSidebar": () => {} } },
  });
  await app.waitFor("id:desktop-shell-root");
  expect(app.shows("id:desk-out-of-focus")).toBe(false);
  await app.press("id:sidebar-settings");
  await app.waitFor("id:desk-out-of-focus");

  // Using the main window brings it forward, and Settings stays open.
  await app.press("id:workbench-sidebar-toggle");
  await app.waitUntil(() => !app.shows("id:desk-out-of-focus"));
  expect(app.windowIds()).toEqual(["main", "settings"]);

  await app.keyboard.press("mod+,");
  await app.waitFor("id:desk-out-of-focus");
  await app.window("settings").pressClose();
  expect(app.shows("id:desk-out-of-focus")).toBe(false);
});
