import { expect, open, test } from "nsh/test";

import { loadPaletteMemory } from "./palette-model.ts";

async function start() {
  const saved: string[][] = [];
  const app = await open("./PaletteVisitRecorder.fixture.tsx", {
    platform: "macos",
    width: 600,
    height: 400,
    clock: {},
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
