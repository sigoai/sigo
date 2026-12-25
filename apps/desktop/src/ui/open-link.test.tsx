import { expect, open, test } from "nsh/test";

const FAILED = "Could not open this page. Try again.";

test("a link opens outside the app, and a notice says when it did not", async () => {
  const app = await open("./open-link.fixture.tsx", { platform: "macos" });
  await app.press("id:page");
  await app.press("id:local-page");
  await app.press("id:settings");
  expect(app.openedUrls()).toEqual([
    "https://sigo.sh/computers/one",
    "http://127.0.0.1:8787/computers/one",
    "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  ]);
  expect(app.shows(FAILED)).toBe(false);

  await app.press("id:not-granted");
  await app.waitFor(FAILED);
  expect(app.openedUrls().length).toBe(3);
});
