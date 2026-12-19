import { expect, open, test } from "nsh/test";

test("renders desktop updates settings section inside native Settings dialog placeholder", async () => {
  const app = await open("../../App.tsx");
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("Updates");
  expect(app.shows("Sigo is up to date.")).toBe(true);
  expect(app.shows("Download updates automatically")).toBe(true);
  expect(app.shows("Check for updates")).toBe(true);
});
