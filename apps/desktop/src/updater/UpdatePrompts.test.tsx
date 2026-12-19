import { expect, open, test } from "nsh/test";

test("renders desktop updates settings section inside native Settings dialog", async () => {
  const app = await open("../../App.tsx");
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desk-settings-nav-updates");
  await app.press("id:desk-settings-nav-updates");
  await app.waitFor("Sigo is up to date.");
  expect(app.shows("Download updates automatically")).toBe(true);
  expect(app.shows("Check for updates")).toBe(true);
});
