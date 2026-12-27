import { expect, open, test } from "nsh/test";

const start = () => open("./LendDialog.fixture.tsx", { platform: "macos" });

test("a terminal is lent to the chosen Bot, and only by the button", async () => {
  const app = await start();
  await app.press("id:lend");
  await app.waitFor("text:Lend SIGO-13 wrap-up?");
  await app.waitFor("id:lend-note");
  expect(app.shows("text:0 sent, 0 different")).toBe(true);
  await app.press("id:choice-nova");
  await app.waitFor(
    "text:Nova answers this agent for you. The agent keeps your access; Sigo does not sandbox it.",
  );
  await app.press("id:lend-confirm");
  await app.waitFor("text:Nova looks after SIGO-13 wrap-up now");
  expect(app.shows("id:lend-dialog")).toBe(false);
});

test("a click that nobody confirmed is sent again as the same one", async () => {
  const app = await start();
  await app.press("id:unconfirmed");
  await app.press("id:lend");
  await app.waitFor("id:lend-note");
  await app.press("id:lend-confirm");
  await app.waitFor("id:lend-problem");
  await app.press("id:lend-confirm");
  await app.waitFor("text:2 sent, 1 different");
});

test("a refusal without a reason says that nothing was lent", async () => {
  const app = await start();
  await app.press("id:refused");
  await app.press("id:lend");
  await app.waitFor("id:lend-note");
  await app.press("id:lend-confirm");
  await app.waitFor("text:Not lent. Look at the terminal and try again.");
});

test("a terminal that cannot be lent says why and leads to the next step", async () => {
  const app = await start();
  await app.press("id:no-conversation");
  await app.press("id:lend");
  await app.waitFor("text:Nothing to look after yet");
  await app.press("id:lend-step-openTerminal");
  await app.waitFor("text:openTerminal");
  expect(app.shows("id:lend-dialog")).toBe(false);
});

test("nothing can be lent while the computer is offline", async () => {
  const app = await start();
  await app.press("id:offline");
  await app.press("id:lend");
  await app.waitFor("id:lend-problem");
  expect(app.accessibility("id:lend-confirm")?.disabled).toBe(true);
});
