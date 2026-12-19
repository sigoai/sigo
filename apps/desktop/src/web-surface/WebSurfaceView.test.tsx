import { expect, open, test } from "nsh/test";

test("renders pre-warm skeleton before ready, Web tabs, and Explainer Peek pin/close", async () => {
  const app = await open("./WebSurfaceView.fixture.tsx");

  // Pre-warm skeleton displays while WebSurfaceReady has not yet arrived.
  expect(app.shows("Preparing workspace surface")).toBe(true);
  expect(app.shows("Workspaces")).toBe(true);
  expect(app.shows("Documents")).toBe(true);
  expect(app.shows("Workbench")).toBe(true);

  // Marking WebSurfaceReady removes the skeleton.
  await app.press("Mark ready");
  expect(app.shows("Preparing workspace surface")).toBe(false);

  // Selecting a Web tab dispatches selectTab.
  await app.press("Documents");
  await app.waitFor("Action: select:tab-docs");

  // Returning to Workbench dispatches hide.
  await app.press("Workbench");
  await app.waitFor("Action: hide");

  // Opening Explainer Peek floats above without losing state, and Open as tab pins it.
  await app.press("Open peek");
  await app.waitFor("Architecture Walkthrough");
  expect(app.shows("Open as tab")).toBe(true);
  await app.press("Open as tab");
  await app.waitFor("Action: pin-peek");
});
