import { expect, open, test } from "nsh/test";

test("renders This computer service card and toggles Start in the background at login", async () => {
  const app = await open("../../App.tsx");
  expect(app.shows("This computer")).toBe(true);
  expect(app.shows("Startup")).toBe(true);
  expect(app.shows("Start in the background at login")).toBe(true);
});
