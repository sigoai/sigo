import { expect, open, test } from "nsh/test";

test("renders pre-warm skeleton before ready without standalone tab bar, and supports Explainer Peek pin/close", async () => {
  const app = await open("./WebSurfaceView.fixture.tsx");

  // Pre-warm skeleton displays while WebSurfaceReady has not yet arrived.
  expect(app.shows("Loading...")).toBe(true);
  expect(app.shows("Workspaces")).toBe(true);
  // Standalone Web tab bar and full-window takeover button are removed (SIGO-1104).
  expect(app.shows("id:web-surface-tabbar")).toBe(false);
  expect(app.shows("id:web-surface-back-to-workbench")).toBe(false);

  // Marking WebSurfaceReady removes the skeleton.
  await app.press("Mark ready");
  expect(app.shows("Loading...")).toBe(false);

  // Opening Explainer Peek floats above without losing state, and Open as tab pins it.
  await app.press("Open peek");
  await app.waitFor("Architecture Walkthrough");
  expect(app.shows("Open as tab")).toBe(true);
  await app.press("Open as tab");
  await app.waitFor("Action: pin-peek");
});
