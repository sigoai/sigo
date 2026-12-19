import { expect, open, test } from "nsh/test";

test("renders terminal font, Option-as-Alt, and Secure Keyboard Entry settings reacting to sigo-native", async () => {
  const app = await open("./TerminalSettingsControls.fixture.tsx");
  expect(app.shows("Terminal")).toBe(true);
  expect(app.shows("14 px")).toBe(true);
  expect(app.shows("Both sides as Alt")).toBe(true);
  expect(app.shows("Secure Keyboard Entry: Off")).toBe(true);

  await app.press("Increase terminal font size");
  await app.waitFor("16 px");

  await app.press("Reset size");
  await app.waitFor("14 px");

  await app.press("Left side only as Alt");
  await app.waitFor("Left side only as Alt");

  await app.press("Both sides as Alt");
  await app.waitFor("Both sides as Alt");
});
