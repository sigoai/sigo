import { expect, open, test } from "nsh/test";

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
  await actions.waitFor("Open in new window");
  expect(actions.shows("New tab here")).toBe(true);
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

  const before = app.workCounts();
  await app.type("id:command-palette-input", "o");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("ArrowUp");
  const after = app.workCounts();

  expect(after.mountItems - before.mountItems).toBeLessThanOrEqual(4);
});
