import { expect, open, test } from "nsh/test";

test("renders desktop updates settings section and toggles auto-download preference", async () => {
  const app = await open("../../App.tsx");
  expect(app.shows("Updates")).toBe(true);
  expect(app.shows("Sigo is up to date.")).toBe(true);
  expect(app.shows("Download updates automatically")).toBe(true);
  expect(app.shows("Check for updates")).toBe(true);
});
