import { expect, open, test } from "nsh/test";

import { QUESTION_PROJECTION } from "./palette-fixture-data.ts";
import { loadPaletteFavorites } from "./palette-model.ts";
import { actionsForPaletteRow } from "./palette-row-actions.ts";

test("renders DeskPalette empty view with Recent, Needs you, Favorites, and what can be done", async () => {
  const app = await open("./CommandPaletteOverlay.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: {
      sigo_fixture_state: JSON.stringify({ view: "empty" }),
      sigo_fixture_theme: "dark",
    },
  });
  await app.waitFor("Open Space");
  expect(app.shows("Recent")).toBe(true);
  expect(app.shows("Needs you")).toBe(true);
  expect(app.shows("Favorites")).toBe(true);
  expect(app.shows("sigo")).toBe(true);
  expect(app.shows("Reviewer")).toBe(true);
  expect(app.shows("id:palette-foot-actions")).toBe(true);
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
  await switching.waitFor("Let go to open");
  expect(switching.shows("Next")).toBe(true);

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
  expect(inside.shows("On the right")).toBe(true);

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
  expect(actions.shows("Choose")).toBe(true);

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
  expect(emptyLabels.shows("id:command-palette-foot")).toBe(false);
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
  await app.waitFor("id:palette-foot-choose");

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

test("the panel keeps its size, whatever is found, and a press inside it does not close it", async () => {
  const closed: unknown[] = [];
  const openView = (view: string) =>
    open("./CommandPaletteOverlay.fixture.tsx", {
      platform: "macos",
      width: 1440,
      height: 900,
      storage: { sigo_fixture_state: JSON.stringify({ view }) },
      modules: { "sigo-native": { "SigoShortcuts.closePalette": () => void closed.push(view) } },
    });
  const full = await openView("empty");
  await full.waitFor("id:command-palette-panel");
  const nothing = await openView("labels-empty");
  await nothing.waitFor("No results found");
  expect(nothing.layout("id:command-palette-panel")).toEqual(
    full.layout("id:command-palette-panel"),
  );

  // Nothing there takes the press, so it cannot reach what closes the palette.
  const taken = await full.press("text:Recent").then(
    () => true,
    () => false,
  );
  expect([taken, closed.length]).toEqual([false, 0]);
  await full.press("id:palette-foot-actions");
  await full.waitFor("id:command-palette-actions");
  await full.press("id:command-palette-backdrop", { position: { x: 10, y: 10 } });
  await full.waitUntil(() => closed.length === 1);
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
  await app.waitFor("shop-web");
  const first = "id:palette-row-space:sp-shop";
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

test("a Task that was found by a label says which label", async () => {
  const app = await open("./CommandPaletteOverlay.fixture.tsx", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    storage: {
      sigo_fixture_state: JSON.stringify({ view: "labels-mixed" }),
      sigo_fixture_theme: "dark",
    },
  });
  await app.waitFor("PAY-39 Refund flow for partial captures");
  for (const task of ["task:PAY-39", "task:PAY-34"])
    expect(app.accessibility(`id:palette-label-${task}-Checkout`)?.label).toBe("Checkout");
  expect(app.shows("id:palette-label-task:PAY-40-Checkout")).toBe(false);
});
