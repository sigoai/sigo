import { expect, open, test } from "nsh/test";

test("General shows this version, and automatic downloads wait in Advanced", async () => {
  const app = await open("../../App.tsx");
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desktop-updater-settings-check");
  expect(app.shows("Check for updates")).toBe(true);
  expect(app.shows("id:desktop-updater-auto-toggle")).toBe(false);
  await app.press("id:desk-settings-general-advanced");
  await app.waitFor("id:desktop-updater-auto-toggle");
});
