import { expect, open, test } from "nsh/test";

test("renders the desktop shell and signed-out account panel while reacting to sigo-native signals", async () => {
  const app = await open("../App.tsx");
  expect(app.shows("Sigo")).toBe(true);
  expect(app.shows("Workbench ready")).toBe(true);
  expect(app.shows("Runtime: ready | Commands: @sigo/commands")).toBe(true);
  expect(app.shows("Not Signed In")).toBe(true);
  expect(app.shows("Get started")).toBe(true);
  expect(app.shows("Sign in")).toBe(true);
});
