import { expect, open, test } from "nsh/test";

import { QUESTION_PROJECTION } from "./palette-fixture-data.ts";
import { loadPaletteFavorites } from "./palette-model.ts";
import { actionsForPaletteRow } from "./palette-row-actions.ts";

test("renders DeskPalette empty view with Recent, Needs you, Favorites, and footer hints", async () => {
  const app = await open("./CommandPaletteOverlay.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: {
      sigo_fixture_state: JSON.stringify({ view: "empty" }),
      sigo_fixture_theme: "dark",
    },
  });
  await app.waitFor("esc Close");
  expect(app.shows("Recent")).toBe(true);
  expect(app.shows("Needs you")).toBe(true);
  expect(app.shows("Favorites")).toBe(true);
  expect(app.shows("sigo")).toBe(true);
  expect(app.shows("Reviewer")).toBe(true);
  expect(app.shows("⌘K Actions")).toBe(true);
  expect(app.shows("↑↓ Select")).toBe(true);
});

test("renders spaces-switching, inside, actions, and labels-empty views", async () => {
  const switching = await open("./CommandPaletteOverlay.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: {
      sigo_fixture_state: JSON.stringify({ view: "spaces-switching" }),
      sigo_fixture_theme: "dark",
    },
  });
  await switching.waitFor("Release ⌘ Open");
  expect(switching.shows("⌘P Next")).toBe(true);
  expect(switching.shows("esc Cancel")).toBe(true);

  const inside = await open("./CommandPaletteOverlay.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: {
      sigo_fixture_state: JSON.stringify({ view: "inside" }),
      sigo_fixture_theme: "dark",
    },
  });
  await inside.waitFor("Tab 1 · main");
  expect(inside.shows("Tab 2 · web")).toBe(true);
  expect(inside.shows("⌘1")).toBe(true);
  expect(inside.shows("⌘2")).toBe(true);
  expect(inside.shows("esc Back")).toBe(true);

  const actions = await open("./CommandPaletteOverlay.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: {
      sigo_fixture_state: JSON.stringify({ view: "actions" }),
      sigo_fixture_theme: "dark",
    },
  });
  await actions.waitFor("New terminal here");
  expect(actions.shows("Copy path")).toBe(true);
  expect(actions.shows("Open in new window")).toBe(false);
  expect(actions.shows("Close Space")).toBe(false);
  expect(actions.shows("Add to Favorites")).toBe(true);
  expect(actions.shows("↵ Choose")).toBe(true);

  const emptyLabels = await open("./CommandPaletteOverlay.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: {
      sigo_fixture_state: JSON.stringify({ view: "labels-empty" }),
      sigo_fixture_theme: "dark",
    },
  });
  await emptyLabels.waitFor("No results found");
  expect(emptyLabels.shows("esc Clear")).toBe(true);
});

test("typing query and moving selection highlight keeps list container stable without rebuild", async () => {
  const app = await open("./CommandPaletteOverlay.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: {
      sigo_fixture_state: JSON.stringify({ view: "results" }),
      sigo_fixture_theme: "dark",
    },
  });
  await app.waitFor("esc Clear");

  const beforeTyping = app.workCounts();
  await app.type("id:command-palette-input", "o");
  const beforeNavigation = app.workCounts();
  expect(beforeNavigation.mountItems - beforeTyping.mountItems).toBeLessThanOrEqual(4);

  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("ArrowUp");
  const after = app.workCounts();

  // Each step updates style, hover tracking and accessibility on the two affected rows.
  expect(after.mountItems - beforeNavigation.mountItems).toBeLessThanOrEqual(18);
  expect(after.layouts).toBe(beforeNavigation.layouts);
});

test("moves the selected Space in both directions from the search input", async () => {
  const app = await open("./CommandPaletteOverlay.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: {
      sigo_fixture_state: JSON.stringify({ view: "spaces" }),
      sigo_fixture_theme: "dark",
    },
  });
  await app.waitFor("edgex-web");
  const first = "id:palette-row-space:sp-edgex";
  const second = "id:palette-row-space:sp-berth";
  expect(app.accessibility(first)?.selected).toBe(true);

  await app.keyboard.press("ArrowDown");
  expect(app.accessibility(first)?.selected).toBe(false);
  expect(app.accessibility(second)?.selected).toBe(true);

  await app.keyboard.press("ArrowUp");
  expect(app.accessibility(first)?.selected).toBe(true);
  expect(app.accessibility(second)?.selected).toBe(false);
});

test("choosing a question opens the conversation of its Bot and offers no terminal actions", async () => {
  const opened: unknown[] = [];
  const app = await open("./PaletteQuestion.fixture.tsx", {
    platform: "macos",
    width: 1000,
    height: 700,
    modules: {
      "sigo-native": {
        "SigoInbox.openEntry": (target: unknown) => {
          opened.push(target);
        },
      },
    },
  });
  await app.waitFor("Guardrail approval");

  const row = QUESTION_PROJECTION.groups[0]?.rows[0];
  const actions = actionsForPaletteRow(row, loadPaletteFavorites(""));
  expect(actions.map((action) => action.title)).toEqual(["Open"]);

  await app.press("id:palette-row-inbox:bot:iris:task-ask");
  await app.waitUntil(() => opened.length === 1);
  expect(opened).toEqual([
    { kind: "botConversation", environmentId: "env-local", botId: "iris", taskId: "task-ask" },
  ]);
});
