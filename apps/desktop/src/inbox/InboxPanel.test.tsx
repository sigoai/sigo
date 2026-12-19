import { expect, open, test } from "nsh/test";

test("renders Inbox agent rows, Next button, collapsed Needs you badge, and never shows forbidden copy", async () => {
  const app = await open("./InboxPanel.fixture.tsx");

  expect(app.shows("Inbox")).toBe(true);
  expect(app.shows("Next")).toBe(true);
  expect(app.shows("Needs you 2")).toBe(true);
  expect(app.shows("desk-ask")).toBe(true);
  expect(app.shows("desk-review")).toBe(true);
  expect(app.shows("In progress 1")).toBe(true);
  expect(app.shows("helper-subagent")).toBe(true);
  expect(app.shows("Done 1")).toBe(true);
  expect(app.shows("shipped")).toBe(true);

  // Forbidden UI copy must never appear.
  expect(app.shows("read-only")).toBe(false);

  // One-click Next dispatches jump & focus.
  await app.press("Next");
  await app.waitFor("Action: next:t1");

  // Clicking an agent row opens its pane.
  await app.press("desk-review");
  await app.waitFor("Action: open:t2");

  // Collapsing Inbox reveals the Needs you count badge and hides rows.
  await app.press("Inbox");
  await app.waitFor("2");
  expect(app.shows("desk-ask")).toBe(false);
});
