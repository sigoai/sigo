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

test("the notice of a closed Space can end what still runs, after one question", async () => {
  const app = await openNotice("space");
  expect(app.shows("Closed sigo. 3 agents still run.")).toBe(true);
  await app.press("End them…");
  await app.waitFor("End 3 agents?");
  await app.press("id:question-cancel");
  await app.waitUntil(() => !app.shows("id:question"));
  expect(app.shows("id:workbench-undo-toast")).toBe(true);
});

test("the notice of a closed tab only offers the way back", async () => {
  const app = await openNotice("offer");
  expect(app.shows("id:workbench-end-closed")).toBe(false);
});
