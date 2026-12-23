import { expect, open, test } from "nsh/test";

test("Cmd+= zooms a visible Web page or Peek, and never the one hidden under Home", async () => {
  const zoomed: string[] = [];
  const app = await open("./PageZoom.fixture.tsx", {
    platform: "macos",
    modules: {
      "sigo-native": {
        "SigoWebSurface.zoomPage": (action: string) => {
          zoomed.push(action);
          return null;
        },
      },
    },
  });
  for (const kind of ["workbench", "home"]) {
    await app.press(`id:show-${kind}`);
    await app.keyboard.press("cmd+=");
    expect(zoomed).toEqual([]);
  }
  await app.press("id:show-page");
  await app.keyboard.press("cmd+=");
  expect(zoomed).toEqual(["in"]);
  await app.press("id:show-peek");
  await app.keyboard.press("cmd+=");
  expect(zoomed).toEqual(["in", "in"]);
});
