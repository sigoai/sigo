import { expect, open, test } from "nsh/test";

test("renders This computer service card inside native Settings dialog placeholder", async () => {
  const app = await open("../../App.tsx");
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("This computer");
  expect(app.shows("Startup")).toBe(true);
  expect(app.shows("Start in the background at login")).toBe(true);
});
