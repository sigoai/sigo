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

test("the native index finds the stored visits and Favorites, so both groups are listed", async () => {
  const command = (commandId: string) => ({ kind: "command", commandId }) as const;
  const { app } = await start({
    palette_memory: serializePaletteMemory(
      recordPaletteVisit(loadPaletteMemory(""), command("settings"), 1_000),
    ),
    palette_favorites: serializeFavorites(
      togglePaletteFavorite(loadPaletteFavorites(""), command("home")),
    ),
  });
  await app.press("id:open-palette");
  await app.waitFor("Recent");
  await app.waitFor("id:palette-row-command:settings");
  await app.waitFor("Favorites");
  await app.waitFor("id:palette-row-command:home");
});
