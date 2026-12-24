import { expect, open, test } from "nsh/test";

import {
  loadPaletteFavorites,
  loadPaletteMemory,
  recordPaletteVisit,
  serializeFavorites,
  serializePaletteMemory,
  togglePaletteFavorite,
} from "./palette-model.ts";

async function start(storage: Record<string, string> = {}) {
  const saved: string[][] = [];
  const app = await open("./PaletteVisitRecorder.fixture.tsx", {
    platform: "macos",
    width: 600,
    height: 400,
    clock: {},
    storage,
    modules: {
      "sigo-native": {
        "SigoShortcuts.savePaletteMemory": (json: string) => {
          saved.push(
            loadPaletteMemory(json).visits.map(({ itemId }) => JSON.parse(itemId).at(-1) as string),
          );
        },
        "SigoShortcuts.recordSpaceVisit": () => {},
      },
    },
  });
  await app.waitFor("id:go-sp-1");
  await app.clock?.runFor(400);
  return { app, saved };
}

test("a Space counts once it stays in front, however someone got there", async () => {
  const { app, saved } = await start();
  expect(saved).toEqual([["sp-1"]]);

  // Passing through is not a visit.
  await app.press("id:go-sp-2");
  await app.press("id:go-sp-3");
  await app.clock?.runFor(400);
  expect(saved.slice(1)).toEqual([["sp-3"]]);

  // Coming back before it settles changes nothing.
  await app.press("id:go-sp-1");
  await app.press("id:go-sp-3");
  await app.clock?.runFor(400);
  expect(saved.length).toBe(2);
});

test("the palette opened right after a navigation already has it in Recent", async () => {
  const { app, saved } = await start();
  await app.press("id:go-sp-2");
  await app.press("id:open-palette");
  expect(saved.slice(1)).toEqual([["sp-2"]]);
  await app.clock?.runFor(400);
  expect(saved.length).toBe(2);
});

test("without a previous place no row is chosen until someone chooses one", async () => {
  const { app } = await start({
    palette_favorites: serializeFavorites(
      togglePaletteFavorite(loadPaletteFavorites(""), { kind: "command", commandId: "new-space" }),
    ),
  });
  await app.press("id:open-palette");
  const row = "id:palette-row-command:new-space";
  await app.waitFor(row);
  expect(app.accessibility(row)?.selected).toBe(false);
  await app.keyboard.press("ArrowDown");
  expect(app.accessibility(row)?.selected).toBe(true);
});

test("the native index finds the stored visits and Favorites, so both groups are listed", async () => {
  const command = (commandId: string) => ({ kind: "command", commandId }) as const;
  const { app } = await start({
    palette_memory: serializePaletteMemory(
      recordPaletteVisit(loadPaletteMemory(""), command("settings"), 1_000),
    ),
    palette_favorites: serializeFavorites(
      togglePaletteFavorite(loadPaletteFavorites(""), command("new-space")),
    ),
  });
  await app.press("id:open-palette");
  await app.waitFor("Recent");
  await app.waitFor("id:palette-row-command:settings");
  expect(app.accessibility("id:palette-row-command:settings")?.selected).toBe(true);
  await app.waitFor("Favorites");
  await app.waitFor("id:palette-row-command:new-space");
});

test("a search replaces a list of the same length", async () => {
  const { app } = await start({
    palette_memory: serializePaletteMemory(
      recordPaletteVisit(loadPaletteMemory(""), { kind: "command", commandId: "settings" }, 1_000),
    ),
  });
  await app.press("id:open-palette");
  await app.waitFor("id:palette-row-command:settings");
  // One group with one row before and after, so the list gives the same cells other rows.
  await app.type("id:command-palette-input", "New Space");
  await app.waitFor("id:palette-row-command:new-space");
  expect(app.shows("id:palette-row-command:settings")).toBe(false);
  expect(app.shows("Recent")).toBe(false);
  expect(app.shows("Results")).toBe(true);
});
