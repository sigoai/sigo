import { expect, open, test } from "nsh/test";

const MACOS = { width: 1120, height: 800, platform: "macos" } as const;
const fixture = () => open("./LivePreviewFrame.fixture.tsx", MACOS);

test("the page stays on screen while its computer is away, and the window says so", async () => {
  const app = await fixture();
  await app.waitFor("id:fixture-page");
  const page = app.layout("id:fixture-page")!;
  expect(app.shows("id:live-preview-message")).toBe(false);

  await app.press("id:show-reconnecting");
  await app.waitFor("Reconnecting…");
  expect(app.layout("id:fixture-page")).toEqual(page);

  await app.press("id:show-offline");
  await app.waitFor("Mac mini is offline.");
  expect(app.shows("Reconnecting…")).toBe(false);
  expect(app.shows("id:live-preview-message")).toBe(false);
  expect(app.layout("id:fixture-page")).toEqual(page);
});

test("a preview that opens fast shows no words", async () => {
  const app = await fixture();
  await app.press("id:show-early");
  await app.waitUntil(() => !app.shows("id:fixture-page"));
  expect(app.shows("id:live-preview-message")).toBe(false);
  await app.press("id:show-opening");
  await app.waitFor("Opening the preview…");
});

test("each stop offers its way on, with the main button last", async () => {
  const app = await fixture();
  const stops = [
    ["slow", "Still opening the preview", "tryAgain"],
    ["offlineAtOpen", "Mac mini is offline", "tryAgain"],
    ["serverStopped", "The site is not running any more", "openTerminal"],
    ["expired", "Reopen preview", "tryAgain"],
    ["unavailable", "Open Sentry on-call", "openBot"],
  ] as const;
  for (const [state, words, action] of stops) {
    await app.press(`id:show-${state}`);
    await app.waitFor(words);
    await app.press(`id:live-preview-${action}`);
    await app.waitFor(`text:did:${action}`);
  }
});

test("without a known terminal the only way on is Try again", async () => {
  const app = await fixture();
  await app.press("id:show-serverStopped");
  await app.waitFor("id:live-preview-openTerminal");
  await app.press("id:show-unknown");
  await app.waitUntil(() => !app.shows("id:live-preview-openTerminal"));
  await app.press("id:live-preview-tryAgain");
  await app.waitFor("text:did:tryAgain");
});

test("Back, Forward and Reload answer only where they can do something", async () => {
  const app = await fixture();
  await app.press("id:live-preview-back");
  await app.waitFor("text:did:back");
  await expect(app.press("id:live-preview-forward")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
  await app.press("id:live-preview-reload");
  await app.waitFor("text:did:reload");

  await app.press("id:show-expired");
  await app.waitFor("Reopen preview");
  for (const button of ["back", "reload"]) {
    await expect(app.press(`id:live-preview-${button}`)).rejects.toMatchObject({
      code: "ERR_NSH_TEST_DISABLED",
    });
  }
});
