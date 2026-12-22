import { expect, open, test } from "nsh/test";

test("renders the skeleton before ready without standalone tab bar, and supports Explainer Peek pin/close", async () => {
  const app = await open("./WebSurfaceView.fixture.tsx");

  // The skeleton shows while WebSurfaceReady has not yet arrived.
  expect(app.shows("id:web-host-skeleton")).toBe(true);
  expect(app.shows("Workspaces")).toBe(true);
  // Standalone Web tab bar and full-window takeover button are removed (SIGO-1104).
  expect(app.shows("id:web-surface-tabbar")).toBe(false);
  expect(app.shows("id:web-surface-back-to-workbench")).toBe(false);

  // Marking WebSurfaceReady removes the skeleton.
  await app.press("Mark ready");
  expect(app.shows("id:web-host-status")).toBe(false);

  // Opening Explainer Peek floats above without losing state, and Open as tab pins it.
  await app.press("Open peek");
  await app.waitFor("Architecture Walkthrough");
  expect(app.shows("Open as tab")).toBe(true);
  await app.press("Open as tab");
  await app.waitFor("Action: pin-peek");
});

test("a slow load offers Reload and a failed one says what to do next", async () => {
  const app = await open("./WebSurfaceView.fixture.tsx");
  expect(app.shows("Reload")).toBe(false);

  await app.press("id:fixture-phase-slow");
  expect(app.shows("This is taking longer than usual.")).toBe(true);
  await app.press("id:web-host-reload");
  await app.waitFor("Action: retry");

  for (const [phase, title, retry] of [
    ["unreachable", "Can't load this page", true],
    ["crashed", "This page stopped working", true],
    ["bundleMissing", "Sigo is missing files", false],
    ["originMissing", "This build has no Web app", false],
  ] as const) {
    await app.press(`id:fixture-phase-${phase}`);
    expect(app.shows(title)).toBe(true);
    expect(app.shows("id:web-host-skeleton")).toBe(false);
    expect(app.shows("id:web-host-retry")).toBe(retry);
  }

  await app.press("Mark ready");
  expect(app.shows("id:web-host-status")).toBe(false);
});
