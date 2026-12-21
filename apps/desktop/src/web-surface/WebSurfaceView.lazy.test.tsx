import { expect, open, test } from "nsh/test";

test("leaves the Web surface cold until first open, shows immediate loading feedback, then keeps it mounted hidden", async () => {
  const app = await open("./WebSurfaceView.lazy.fixture.tsx");

  // Terminal-only state: no skeleton and no loading work before explicit demand.
  expect(app.shows("id:web-surface-skeleton")).toBe(false);

  // First open shows the native loading skeleton immediately while WebSurfaceReady is pending.
  await app.press("id:fixture-open-web");
  expect(app.shows("id:web-surface-skeleton")).toBe(true);
  expect(app.shows("Workspaces")).toBe(true);
  expect(app.shows("Loading...")).toBe(true);

  // Hiding the pending surface pauses presentation without leaving the loading overlay visible.
  await app.press("id:fixture-hide-web");
  expect(app.shows("id:web-surface-skeleton")).toBe(false);

  // Reopen, confirm the skeleton is shown before ready, then clear it once WebKit finishes.
  await app.press("id:fixture-open-web");
  expect(app.shows("id:web-surface-skeleton")).toBe(true);
  await app.press("id:fixture-mark-ready");
  expect(app.shows("id:web-surface-skeleton")).toBe(false);
  expect(app.shows("Loading...")).toBe(false);
});
