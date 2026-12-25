import { expect, open, test } from "nsh/test";

test("the question before a close goes away only when it was told so and the pane was closed", async () => {
  const app = await open("./CloseQuestion.fixture.tsx", { platform: "macos" });

  await app.press("id:close-pane");
  await app.waitFor("text:Close this pane?");
  await app.press("id:question-never-ask");
  await app.press("id:question-cancel");
  expect(app.shows("text:asks true, closed none")).toBe(true);

  await app.press("id:close-pane");
  await app.waitFor("text:Close this pane?");
  await app.press("id:question-confirm");
  await app.waitFor("text:asks true, closed 2");

  await app.press("id:close-pane");
  await app.waitFor("text:Close this pane?");
  await app.press("id:question-never-ask");
  await app.press("id:question-confirm");
  await app.waitFor("text:asks false, closed 2 3");

  await app.press("id:close-pane");
  await app.waitFor("text:asks false, closed 2 3 4");
  expect(app.shows("text:Close this pane?")).toBe(false);

  await app.press("id:ask-again");
  await app.press("id:close-pane");
  await app.waitFor("text:Close this pane?");
});

test("the keyboard starts at Cancel, not at the checkbox", async () => {
  const app = await open("./CloseQuestion.fixture.tsx", { platform: "macos" });
  await app.press("id:close-pane");
  await app.waitFor("text:Close this pane?");
  await app.keyboard.press("space");
  expect(app.shows("text:Close this pane?")).toBe(false);
  expect(app.shows("text:asks true, closed none")).toBe(true);
});
