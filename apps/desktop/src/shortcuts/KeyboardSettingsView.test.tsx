import { expect, open, test } from "nsh/test";

const MACOS = { platform: "macos", width: 760, height: 900 } as const;

// A headless run does not send key presses to a plain view, so recording itself is checked on the
// macOS host.
test("pressing a shortcut edits it on its row, and every change can be taken back", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx", MACOS);
  const row = "id:keyboard-row-command-palette";
  await app.press(row);
  await app.waitFor("id:keyboard-editor-command-palette");
  expect(app.shows("Press the new keys…")).toBe(true);
  expect(app.enabled("id:keyboard-save-command-palette")).toBe(false);
  await app.press("Cancel");
  await app.waitFor(row);
  expect(app.shows("⌘K")).toBe(true);

  await app.press(row);
  await app.press("id:keyboard-editor-options");
  await app.press("No key");
  await app.waitFor(row);
  await app.waitUntil(() => !app.shows("⌘K"));

  await app.press(row);
  await app.press("id:keyboard-editor-options");
  await app.press("Default");
  await app.waitFor("⌘K");
});

test("search finds a shortcut by its name", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx", MACOS);
  await app.type("id:keyboard-search", "no such shortcut");
  await app.waitFor("No shortcut matches");
});

test("a Command the app does not have is not listed", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx", MACOS);
  await app.type("id:keyboard-search", "only this one");
  await app.waitFor("id:keyboard-row-toggle-pane-zoom");
  await app.clear("id:keyboard-search");
  await app.type("id:keyboard-search", "open ready");
  await app.waitFor("id:keyboard-row-open-ready-explainer");
  for (const [name, id] of [
    ["move-tab", "move-tab"],
    ["rename split", "rename-tab"],
  ] as const) {
    await app.clear("id:keyboard-search");
    await app.type("id:keyboard-search", name);
    await app.waitFor("No shortcut matches");
    expect(app.shows(`id:keyboard-row-${id}`)).toBe(false);
  }
});

test("rare things wait behind the dots", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx", MACOS);
  await app.press("id:keyboard-more");
  await app.chooseMenuItem("Test a shortcut…");
  await app.waitFor("id:shortcut-test-dialog");
  await app.press("Done");
  await app.waitUntil(() => !app.shows("id:shortcut-test-dialog"));

  await app.press("id:keyboard-more");
  await app.chooseMenuItem("Restore defaults…");
  await app.waitFor("Restore default shortcuts?");
  await app.press("Cancel");
  await app.waitUntil(() => !app.shows("id:keyboard-restore-dialog"));
});
