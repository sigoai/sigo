import { expect, open, test } from "nsh/test";

const openNotice = async (undo: string) => {
  const app = await open("./UndoCloseToast.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
    storage: { sigo_fixture_state: JSON.stringify({ undo }) },
  });
  await app.waitFor("id:workbench-undo-toast");
  return app;
};

test("the notice of a close only offers the way back", async () => {
  const app = await openNotice("space");
  expect(app.shows("Closed sigo and its 3 agents")).toBe(true);
  expect(app.shows("id:workbench-undo-close-action")).toBe(true);
});

test("the notice of a program that did not end has no way back", async () => {
  const app = await openNotice("stuck");
  expect(app.shows("It may still run.")).toBe(true);
  expect(app.shows("id:workbench-undo-close-action")).toBe(false);
});
