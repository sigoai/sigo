import { expect, open, test } from "nsh/test";

const OUT_OF_FOCUS = "id:desk-out-of-focus";

test("a dialog puts the whole window out of focus and leaves the stage as it was", async () => {
  const app = await open("./WebDialogView.fixture.tsx");
  expect(app.shows("stage workbench ")).toBe(true);
  expect(app.shows(OUT_OF_FOCUS)).toBe(false);

  await app.press("Over terminals");
  expect(app.shows("stage workbench ")).toBe(true);
  expect(app.shows(OUT_OF_FOCUS)).toBe(true);

  await app.press("Over a page");
  expect(app.shows("stage page /computers/env-local/bots/b-1")).toBe(true);

  await app.press("Ready");
  expect(app.shows("id:web-dialog-waiting")).toBe(false);
  expect(app.shows("id:web-dialog")).toBe(true);
});

test("until New Bot has a page, a card stands in for it that can be closed", async () => {
  const app = await open("./WebDialogView.fixture.tsx");
  await app.press("Over terminals");
  expect(app.shows("id:web-host-skeleton")).toBe(true);

  await app.press("Fail");
  await app.press("id:web-host-retry");
  await app.waitFor("last retry");

  await app.press("id:web-dialog-close");
  await app.waitFor("last close ");
  expect(app.shows("id:web-dialog-waiting")).toBe(false);
  expect(app.shows(OUT_OF_FOCUS)).toBe(false);

  await app.press("Over a page");
  await app.keyboard.press("escape");
  await app.waitFor("last close /computers/env-local/bots/b-1");
  expect(app.shows("id:web-dialog-waiting")).toBe(false);
});

test("a question of the main window puts it out of focus too", async () => {
  const app = await open("./WebDialogView.fixture.tsx");
  await app.press("Ask");
  await app.waitFor("Delete Nova?");
  expect(app.shows(OUT_OF_FOCUS)).toBe(true);
  await app.press("Cancel");
  expect(app.shows(OUT_OF_FOCUS)).toBe(false);
});
