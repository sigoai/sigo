import { type App, expect, open, test } from "nsh/test";
import type { LayoutCommand } from "sigo-native";

import { type FileKeyPress, readFileKey } from "./files-keyboard.ts";

const ROOT = "/Users/dev/sigo";

async function openFiles(platform: "linux" | "macos" = "linux") {
  const panes: string[] = [];
  const app = await open("./FilesKeyboard.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    // Headless runs send plain keys to a focused view on Linux only.
    platform,
    modules: {
      "sigo-native": {
        "SigoLayout.dispatch": (intent: LayoutCommand) => {
          if (intent.type === "openFilePane") panes.push(intent.path);
          return {};
        },
      },
    },
  });
  return { app, panes };
}

/** A click on a folder gives the list the keyboard, and a second one closes the folder again. */
async function focusTree(app: App) {
  await app.press("id:files-tree-row-docs");
  await app.press("id:files-tree-row-docs");
  await app.waitFor("selected docs");
}

async function press(app: App, ...keys: string[]) {
  for (const key of keys) await app.keyboard.press(key);
}

test("the arrow, Home and End keys walk the tree and scroll to the row", async () => {
  const { app } = await openFiles();
  await focusTree(app);
  await press(app, "down");
  await app.waitFor("selected src");
  await press(app, "up");
  await app.waitFor("selected docs");
  await press(app, "end");
  await app.waitFor("selected zebra.ts");
  const bottomOf = (path: string) => {
    const row = app.layout(`id:files-tree-row-${path}`);
    return row ? row.y + row.height : Number.NaN;
  };
  // The window is 900 points high and the list ends inside it.
  expect(bottomOf("zebra.ts")).toBeLessThan(901);
  expect(bottomOf("docs")).toBeLessThan(0);
  await press(app, "home");
  await app.waitFor("selected docs");
  expect(bottomOf("docs")).toBeGreaterThan(0);
});

test("Right opens a folder then enters it, and Left goes back out", async () => {
  const { app } = await openFiles();
  await focusTree(app);
  await press(app, "right");
  await app.waitFor("id:files-tree-row-docs/adr");
  expect(app.shows("selected docs")).toBe(true);
  await press(app, "right");
  await app.waitFor("selected docs/adr");
  await press(app, "down");
  await app.waitFor("selected docs/glossary.md");
  await press(app, "right");
  expect(app.shows("selected docs/glossary.md")).toBe(true);
  await press(app, "left");
  await app.waitFor("selected docs");
  await press(app, "left");
  expect(app.shows("id:files-tree-row-docs/adr")).toBe(false);
  expect(app.shows("selected docs")).toBe(true);
});

test("a click on a row in view leaves the tree scrolled where it is", async () => {
  const { app } = await openFiles();
  const top = () => app.layout("id:files-tree-row-row-20.txt")?.y ?? 0;
  const atStart = top();
  await app.scroll("id:files-tree-list", 300);
  const scrolled = top();
  expect(scrolled).toBeLessThan(atStart);
  await app.press("id:files-tree-row-row-20.txt");
  await app.waitFor("peek row-20.txt");
  expect(top()).toBe(scrolled);
});

test("typed letters find a name, and a slash opens the filter", async () => {
  const { app } = await openFiles();
  await focusTree(app);
  await press(app, "p", "a", "n");
  await app.waitFor("selected pane.ts");
  expect(app.shows("peek closed")).toBe(true);
  await press(app, "/");
  await app.waitFor("id:files-filter-input");
});

test("Enter opens a file as a pane, and Enter and Space both toggle a folder", async () => {
  const { app, panes } = await openFiles();
  await focusTree(app);
  await press(app, "enter");
  await app.waitFor("id:files-tree-row-docs/adr");
  await press(app, "space");
  expect(app.shows("id:files-tree-row-docs/adr")).toBe(false);
  expect(app.shows("peek closed")).toBe(true);
  expect(panes).toEqual([]);

  await press(app, "p", "enter");
  expect(panes).toEqual([`${ROOT}/package.json`]);
  expect(app.shows("peek closed")).toBe(true);
});

test("Option+Command+C copies the path, and Shift+F10 opens the row menu", async () => {
  const { app } = await openFiles();
  await focusTree(app);
  await press(app, "p", "ctrl+alt+c");
  expect(app.clipboard()).toBe(`${ROOT}/package.json`);
  await press(app, "shift+f10");
  expect(app.menu()?.map((item) => item.label)).toContain("Copy relative path");
  await app.closeMenu();
});

test("Space opens File Peek, the arrows, Home and End change its file, and Space closes it", async () => {
  const { app } = await openFiles();
  await focusTree(app);
  await press(app, "p", "space");
  await app.waitFor("peek package.json");
  await press(app, "down");
  await app.waitFor("peek pane.ts");
  await press(app, "up", "up");
  await app.waitFor("peek logo.bin");
  await press(app, "end");
  await app.waitFor("peek zebra.ts");
  // The first row is a folder: it is selected and the peek keeps its file.
  await press(app, "home");
  await app.waitFor("selected docs");
  expect(app.shows("peek zebra.ts")).toBe(true);
  await press(app, "end", "space");
  await app.waitFor("peek closed");
  // The list has the keyboard again.
  await press(app, "up");
  await app.waitFor("selected row-59.txt");
  expect(app.shows("peek closed")).toBe(true);
});

test("File Peek copies the path, opens a pane and closes with Escape", async () => {
  const { app, panes } = await openFiles();
  await focusTree(app);
  await press(app, "p", "space");
  await app.waitFor("peek package.json");
  await press(app, "ctrl+alt+c");
  expect(app.clipboard()).toBe(`${ROOT}/package.json`);
  await press(app, "escape");
  await app.waitFor("peek closed");
  await press(app, "space");
  await app.waitFor("peek package.json");
  await press(app, "enter");
  expect(panes).toEqual([`${ROOT}/package.json`]);
  await app.waitFor("peek closed");
});

test("a binary or deleted file does not open as a pane", async () => {
  const { app, panes } = await openFiles();
  await focusTree(app);
  await press(app, "l", "space");
  await app.waitFor("peek logo.bin");
  await press(app, "enter");
  expect(app.shows("peek logo.bin")).toBe(true);
  await press(app, "escape");

  await app.press("id:tab-changes");
  await app.press("id:files-change-row-apps/web/src/ui/pane-legacy.tsx");
  await app.waitFor("peek apps/web/src/ui/pane-legacy.tsx");
  await press(app, "enter");
  expect(app.shows("peek apps/web/src/ui/pane-legacy.tsx")).toBe(true);
  expect(panes).toEqual([]);
});

test("File Peek gives the keyboard back to the terminal it came from", async () => {
  const { app } = await openFiles();
  await app.press("id:open-from-terminal");
  await app.waitFor("peek pane.ts");
  await app.waitFor("terminal waits");
  await press(app, "space");
  await app.waitFor("peek closed");
  await app.waitFor("terminal has the keyboard");
});

test("a button and the filter field keep their keys", async () => {
  const { app, panes } = await openFiles();
  await focusTree(app);
  await press(app, "p", "space");
  await app.waitFor("peek package.json");
  // Tab goes to the first button of the peek.
  await press(app, "tab", "down", "end");
  expect(app.shows("peek package.json")).toBe(true);
  expect(app.shows("selected package.json")).toBe(true);
  await press(app, "escape");
  await app.waitFor("peek closed");

  await press(app, "/");
  await app.waitFor("id:files-filter-input");
  await app.type("id:files-filter-input", "pa");
  await app.waitFor('filter "pa"');
  await press(app, "down", "home", "end", "space");
  await app.waitFor('filter "pa "');
  await press(app, "enter");
  expect(app.shows("selected package.json")).toBe(true);
  expect(app.shows("peek closed")).toBe(true);
  expect(panes).toEqual([]);
  await press(app, "escape");
  await app.waitFor("no filter");
  // The list has the keyboard again.
  await press(app, "down");
  await app.waitFor("selected pane.ts");
});

test("Escape cancels a composition before it closes the filter", async () => {
  const { app } = await openFiles("macos");
  await app.press("id:files-filter-toggle");
  await app.compose("id:files-filter-input", "wen");
  await press(app, "escape");
  expect(app.shows("id:files-filter-input")).toBe(true);
  await app.compose("id:files-filter-input", "");
  await press(app, "escape");
  await app.waitFor("no filter");
});

test("no key acts while an input method composes", () => {
  const none = { control: false, alt: false, shift: false, platform: false };
  const typed = (key: string, more: Partial<FileKeyPress> = {}): FileKeyPress => ({
    key,
    repeat: false,
    isComposing: false,
    modifiers: none,
    ...more,
  });
  for (const key of ["Enter", " ", "Escape", "ArrowDown", "Home", "a", "/"]) {
    expect(readFileKey(typed(key, { isComposing: true }))).toBe(null);
    expect(readFileKey(typed(key))).not.toBe(null);
    expect(readFileKey(typed(key, { modifiers: { ...none, platform: true } }))).toBe(null);
  }
  expect(readFileKey(typed(" ", { repeat: true }))).toBe(null);
  expect(readFileKey(typed("c", { modifiers: { ...none, platform: true, alt: true } }))).toEqual({
    kind: "copyPath",
  });
});
