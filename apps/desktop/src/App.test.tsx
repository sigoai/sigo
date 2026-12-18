import { expect, open, test } from "nsh/test";

test("renders the empty desktop shell and reacts to sigo-native signals", async () => {
  const app = await open("../App.tsx");
  expect(app.shows("Sigo")).toBe(true);
  expect(app.shows("Workbench ready")).toBe(true);
  expect(app.shows("Counter: 0 (rev 0)")).toBe(true);
  await app.press("Increment");
  await app.waitFor("Counter: 1 (rev 1)");
});
