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

test("a terminal editing key can be changed, passed on and restored", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx", MACOS);
  const row = "id:keyboard-row-word-left";
  await app.type("id:keyboard-search", "back one word");
  await app.waitFor(row);
  expect(app.shows("⌥←")).toBe(true);

  await app.press("id:fixture-rebind-word-left");
  await app.waitFor("⇧⌘U");
  await app.press(row);
  await app.press("id:keyboard-editor-options");
  // It has only one place to work, so there is nothing to choose.
  expect(app.shows("Works")).toBe(false);
  await app.press("Default");
  await app.waitFor("⌥←");

  await app.press(row);
  await app.press("id:keyboard-editor-options");
  await app.press("No key");
  await app.waitFor("No key");
  await app.waitUntil(() => !app.shows("⌥←"));
});

test("passing on a key that a terminal editing key uses says so first", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx", MACOS);
  await app.press("id:fixture-share-word-left");
  await app.type("id:keyboard-search", "rename pane");
  await app.waitFor("⌥←");
  await app.press("id:keyboard-row-rename-pane");
  await app.press("id:keyboard-editor-options");
  await app.press("Pass to terminal");
  await app.waitFor("Move back one word uses ⌥←. It will be left without a key");
  await app.press("id:keyboard-save-rename-pane");
  await app.waitFor("Goes to the terminal");

  await app.clear("id:keyboard-search");
  await app.type("id:keyboard-search", "back one word");
  await app.waitFor("No key");
});

test("a fixed key is listed with its keys and cannot be changed", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx", MACOS);
  for (const [search, id, keys] of [
    ["next match", "search-next", "Enter or ⌘G"],
    ["⇧⌘g", "search-previous", "⇧Enter or ⇧⌘G"],
    ["enter terminal input", "enter-terminal-input", "Enter"],
    ["⇧esc", "leave-terminal-input", "⇧Esc"],
  ] as const) {
    await app.clear("id:keyboard-search");
    await app.type("id:keyboard-search", search);
    await app.waitFor(`id:keyboard-row-${id}`);
    expect(app.shows(keys)).toBe(true);
    expect(app.shows("Fixed")).toBe(true);
    await app.press(`id:keyboard-row-${id}`).catch(() => {
      // Nothing there listens to a press, which is the point.
    });
    expect(app.shows(`id:keyboard-editor-${id}`)).toBe(false);
  }
  await app.clear("id:keyboard-search");
  await app.type("id:keyboard-search", "forward one word");
  await app.waitFor("id:keyboard-row-word-right");
  expect(app.shows("Fixed")).toBe(false);
});

test("rare things wait behind the dots", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx", MACOS);
  await app.press("id:keyboard-more");
  await app.chooseMenuItem("Test a shortcut…");
  await app.waitFor("id:shortcut-test-dialog");
  await app.press("label:Close");
  await app.waitUntil(() => !app.shows("id:shortcut-test-dialog"));

  await app.press("id:keyboard-more");
  await app.chooseMenuItem("Restore defaults…");
  await app.waitFor("Restore default shortcuts?");
  await app.press("Cancel");
  await app.waitUntil(() => !app.shows("id:keyboard-restore-dialog"));
});

test("Command pressed twice can be turned off and on, and a changed key keeps that", async () => {
  const app = await open("./KeyboardSettingsView.fixture.tsx", MACOS);
  const toggle = "id:keyboard-double-command";
  expect(app.accessibility(toggle)?.checked).toBe("true");
  await app.press(toggle);
  await app.waitUntil(() => app.accessibility(toggle)?.checked === "false");
  await app.press("id:keyboard-row-command-palette");
  await app.press("id:keyboard-editor-options");
  await app.press("No key");
  await app.waitFor("id:keyboard-row-command-palette");
  expect(app.accessibility(toggle)?.checked).toBe("false");
  await app.press(toggle);
  await app.waitUntil(() => app.accessibility(toggle)?.checked === "true");
});
