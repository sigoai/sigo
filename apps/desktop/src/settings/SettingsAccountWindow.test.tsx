import { expect, open, test } from "nsh/test";

test("Appearance changes both windows and remembers preferences when Settings reopens", async () => {
  const app = await open("../../App.tsx", { platform: "macos" });
  await app.waitFor("id:desktop-shell-root");
  await app.press("id:desk-sidebar-settings-button");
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
  await app.press("id:desk-settings-density-compact");
  const light = app.viewStyle("id:desk-settings-theme-light")?.backgroundColor;
  const compact = app.viewStyle("id:desk-settings-density-compact")?.backgroundColor;

  await app.window("settings").pressClose();
  await app.keyboard.press("mod+,");
  await app.waitFor("id:desk-settings-page-appearance");
  expect(app.viewStyle("id:desk-settings-theme-light")?.backgroundColor).toBe(light);
  expect(app.viewStyle("id:desk-settings-density-compact")?.backgroundColor).toBe(compact);

  await app.press("id:desk-settings-nav-account");
  await app.waitFor("id:desktop-account-sign-in");
  expect(app.shows("id:desk-settings-nav-tokens")).toBe(false);
  await app.press("id:desk-settings-nav-plan");
  await app.waitFor("id:desk-settings-page-plan");
  await app.press("id:desk-settings-nav-models");
  await app.waitFor("id:desk-settings-page-models");
  expect(app.windowIds()).toEqual(["main", "settings"]);
});
