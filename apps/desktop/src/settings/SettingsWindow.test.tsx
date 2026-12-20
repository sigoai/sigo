import { expect, open, test } from "nsh/test";

test("Settings opens from the workbench and keyboard, remembers the section, and closes independently", async () => {
  const app = await open("../../App.tsx", { platform: "macos" });
  await app.waitFor("id:desk-sidebar-settings-button");
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desk-settings-page-general");
  expect(app.windowIds()).toEqual(["main", "settings"]);
  expect(app.window("settings").state()?.contentBounds.size.width).toBe(780);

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
