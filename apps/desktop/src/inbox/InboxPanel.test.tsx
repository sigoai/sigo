import { expect, open, test } from "nsh/test";

test("renders Inbox agent rows, Next button, collapsed Needs you badge, and never shows forbidden copy", async () => {
  const app = await open("./InboxPanel.fixture.tsx");

  expect(app.shows("Inbox")).toBe(true);
  expect(app.shows("Next")).toBe(true);
  expect(app.shows("Needs you 3")).toBe(true);
  expect(app.shows("desk-ask")).toBe(true);
  expect(app.shows("desk-review")).toBe(true);
  expect(app.shows("In progress 1")).toBe(true);
  expect(app.shows("helper-subagent")).toBe(true);
  expect(app.shows("Done 2")).toBe(true);
  expect(app.shows("shipped")).toBe(true);

  // Forbidden UI copy must never appear.
  expect(app.shows("read-only")).toBe(false);

  // One-click Next dispatches jump & focus.
  await app.press("Next");
  await app.waitFor("Action: next:t1");

  // Clicking an agent row opens its pane.
  await app.press("desk-review");
  await app.waitFor("Action: open:terminal:env-local:core-1:t2");

  // Collapsing Inbox reveals the Needs you count badge and hides rows.
  await app.press("Inbox");
  await app.waitFor("3");
  expect(app.shows("desk-ask")).toBe(false);
});

test("a Bot task row shows the Bot, opens it, and offers only actions that work", async () => {
  const app = await open("./InboxPanel.fixture.tsx", { platform: "macos" });

  expect(app.shows("id:inbox-bot-avatar-task-ask")).toBe(true);
  expect(app.shows("id:inbox-bot-avatar-t1")).toBe(false);

  await app.press("id:inbox-entry-task-ask");
  await app.waitFor("Action: open:botTask:env-local:iris:task-ask");

  await app.rightClick("id:inbox-entry-task-ask");
  await app.press("id:fixture-read-menu");
  await app.waitFor("Menu: inbox-open-bot");

  // A finished, unread task can also be marked read.
  await app.rightClick("id:inbox-entry-task-done");
  await app.press("id:fixture-read-menu");
  await app.waitFor("Menu: inbox-open-bot,inbox-read");
  await app.press("id:fixture-pick-read");
  await app.waitFor("Action: read:task-done");
});

test("a Computer without agent status hides no other rows", async () => {
  const app = await open("./InboxPanel.fixture.tsx", { platform: "macos" });

  expect(app.shows("No terminals on vps-tokyo have reported agent status yet.")).toBe(true);
  expect(app.shows("desk-ask")).toBe(true);
  expect(app.shows("Guardrail approval")).toBe(true);

  await app.press("deploy-shell");
  await app.waitFor("Action: open:terminal:env-remote:core-2:t-shell");
});
