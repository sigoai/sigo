import { type App, expect, open, test } from "nsh/test";
import type { LayoutCommand } from "sigo-native";

const COMPUTER = ["env-local", "core-local"];
const PEEKED = "apps/web/src/features/workbench/workbench-layout.tsx";
const FILE_ROW = "id:files-tree-row-AGENTS.md";
const FOLDER_ROW = "id:files-tree-row-.agents";
const TERMINAL = "claude";
const NO_TERMINAL = "Insert path (no terminal on this computer)";

interface Calls {
  readonly intents: unknown[];
  readonly native: unknown[][];
}

async function openActions(dispatch: () => unknown = () => ({})) {
  const calls: Calls = { intents: [], native: [] };
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.native.push([name, ...args]);
      return null;
    };
  const app = await open("./FilesActions.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    platform: "macos",
    modules: {
      nsh: { "Clipboard.writeText": () => Promise.reject(new Error("no pasteboard")) },
      "sigo-native": {
        "SigoLayout.dispatch": (intent: LayoutCommand) => {
          calls.intents.push(intent);
          return dispatch();
        },
        "SigoFiles.closeFilePeek": record("close"),
        "SigoFiles.insertIntoFocusedTerminal": record("insert"),
        "SigoFiles.insertPathIntoFocusedTerminal": record("insertPath"),
        "SigoFiles.openExternally": record("openExternally"),
      },
    },
  });
  return { app, calls };
}

function menuLabels(app: App) {
  return app.menu()?.flatMap((item) => (item.label ? [item.label] : []));
}

test("Open as pane in File Peek opens the file beside the focused pane and closes the peek", async () => {
  const { app, calls } = await openActions();
  await app.press("id:open-peek");
  await app.press("id:file-peek-open-as-pane");
  expect(calls.intents).toEqual([
    {
      type: "openFilePane",
      environmentId: "env-local",
      coreId: "core-local",
      path: `/Users/dev/sigo/${PEEKED}`,
      direction: "right",
    },
  ]);
  expect(calls.native).toEqual([["close"]]);
});

test("a file that cannot open as a pane stays in File Peek", async () => {
  const { app, calls } = await openActions(() => Promise.reject(new Error("no focused Pane")));
  await app.press("id:open-peek");
  await app.press("id:file-peek-open-as-pane");
  expect(calls.intents.length).toBe(1);
  expect(calls.native).toEqual([]);
  expect(app.shows("id:file-peek-dialog")).toBe(true);
});

test("a file row opens as a pane, goes into the focused terminal and opens in the editor", async () => {
  const { app, calls } = await openActions();
  await app.rightClick(FILE_ROW);
  expect(menuLabels(app)).toEqual([
    "Peek",
    "Open as pane",
    "Open in default app",
    "Reveal in Finder",
    `Insert path (${TERMINAL})`,
    "Copy path",
    "Copy relative path",
  ]);
  await app.chooseMenuItem("Open as pane");
  await app.rightClick(FILE_ROW);
  await app.chooseMenuItem(`Insert path (${TERMINAL})`);
  await app.rightClick(FILE_ROW);
  await app.chooseMenuItem("Open in default app");
  const path = "/Users/dev/sigo/AGENTS.md";
  expect(calls.intents).toEqual([
    {
      type: "openFilePane",
      environmentId: "env-local",
      coreId: "core-local",
      path,
      direction: "right",
    },
  ]);
  expect(calls.native).toEqual([
    ["insertPath", ...COMPUTER, path],
    ["openExternally", path],
  ]);
});

test("a folder row has no file actions, and a file of another computer has no local ones", async () => {
  const { app } = await openActions();
  await app.rightClick(FOLDER_ROW);
  expect(menuLabels(app)).toEqual([
    "Reveal in Finder",
    `Insert path (${TERMINAL})`,
    "Copy path",
    "Copy relative path",
  ]);
  await app.closeMenu();

  await app.press("id:list-remote-files");
  await app.press("id:show-other-computer");
  await app.rightClick(FILE_ROW);
  expect(menuLabels(app)).toEqual([
    "Peek",
    "Open as pane",
    NO_TERMINAL,
    "Copy path",
    "Copy relative path",
  ]);
});

test("Send and Command+Enter put the selected lines into the focused terminal", async () => {
  const { app, calls } = await openActions();
  await app.press("id:open-peek");
  await app.keyboard.press("cmd+enter");
  expect(calls.native).toEqual([]);

  await app.press("text:2");
  await app.press("text:4");
  await app.press("id:file-peek-send-selection");
  await app.keyboard.press("cmd+enter");
  const sent = ["insert", ...COMPUTER, `${PEEKED}:2-4`];
  expect(calls.native).toEqual([sent, sent]);

  await app.press("id:show-other-computer");
  expect(app.shows("No terminal on this computer")).toBe(true);
  expect(app.enabled("id:file-peek-send-selection")).toBe(false);
  await app.keyboard.press("cmd+enter");
  expect(calls.native.length).toBe(2);
});

test("the keys of File Peek still work after a click in its text", async () => {
  const { app, calls } = await openActions();
  await app.press("id:open-peek");
  await app.press("text:const GAP = 6;");
  await app.keyboard.press("enter");
  expect(calls.intents.length).toBe(1);
  await app.press("id:open-peek");
  await app.drag("text:const GAP = 6;", "text:import { useState } from 'react';");
  expect(app.shows("id:file-peek-send-selection")).toBe(true);
  // The first Escape only ends the selection.
  await app.keyboard.press("escape");
  expect(calls.native).toEqual([["close"]]);
  await app.keyboard.press("escape");
  expect(calls.native).toEqual([["close"], ["close"]]);
});

test("a path that could not be copied says so", async () => {
  const { app } = await openActions();
  await app.rightClick(FILE_ROW);
  await app.chooseMenuItem("Copy path");
  await app.waitFor("Could not copy the path. Try again.");
});

test("another folder with as many files replaces every row", async () => {
  const { app, calls } = await openActions();
  await app.press("id:list-other-folder");
  await app.waitFor("id:files-tree-row-other/AGENTS.md");
  expect(app.shows(FILE_ROW)).toBe(false);
  await app.rightClick("id:files-tree-row-other/AGENTS.md");
  await app.chooseMenuItem("Open in default app");
  expect(calls.native).toEqual([["openExternally", "/Users/dev/sigo/other/AGENTS.md"]]);
});
