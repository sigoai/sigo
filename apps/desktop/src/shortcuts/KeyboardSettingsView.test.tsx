import { expect, open, test } from "nsh/test";

test("renders Keyboard Settings, inline binding editor, diagnostic toggle, and restore defaults dialog", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx");
  await app.waitFor("Shortcuts");
  expect(app.shows("Search by action, key, or scope")).toBe(true);
  expect(app.shows("Backup and restore")).toBe(true);
  expect(app.shows("Test shortcut")).toBe(true);

  await app.press("Test shortcut");
  await app.waitFor("Preview context");
  expect(app.shows("Close test")).toBe(true);

  await app.press("Close test");
  await app.waitFor("Test shortcut");

  await app.press("Restore defaults...");
  await app.waitFor("Restore all defaults?");
  expect(
    app.shows(
      "Default shortcuts come back for this device and host, copy on select turns off, and the Option key goes back to native. Your calibrated exit key Shift+Escape stays.",
    ),
  ).toBe(true);

  await app.press("Cancel");
  await app.waitFor("Shortcuts");
});
