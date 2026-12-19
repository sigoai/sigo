import { expect, open, test } from "nsh/test";

test("renders virtualized native Chat rows, tool groups, permissions, settings, and ADR-0086 fallback states", async () => {
  const app = await open("./ChatPane.fixture.tsx");

  expect(app.shows("Ran 1 command, read 1 file")).toBe(true);
  expect(app.shows("Allow cargo test?")).toBe(true);
  expect(app.shows("Replace and send")).toBe(true);
  expect(
    app.shows(
      "Needs the terminal: The agent is asking to trust this folder. Open in terminal to confirm.",
    ),
  ).toBe(true);
  expect(app.shows("Model: Sonnet")).toBe(true);
  expect(app.shows("Font size 14 px")).toBe(true);

  // Expand grouped tool calls and answer permission inline.
  await app.press("Expand");
  await app.waitFor("Ran · cargo test");

  await app.press("1. Yes");
  await app.waitFor("Permission answered: 1. Yes");

  // Switch agent model setting through the native settings menu.
  await app.press("Model: Sonnet");
  await app.waitFor("Opus");
  await app.press("Opus");
  await app.waitFor("Model: Opus");

  // Unavailable state surfaces ADR-0086 copy with Open in terminal action.
  await app.press("Toggle unavailable");
  await app.waitFor("Chat is not available for this terminal");
  expect(
    app.shows(
      "Codex is running in shared daemon mode; start Codex with --no-daemon for Chat. The terminal still works.",
    ),
  ).toBe(true);

  // Open in terminal switches same-pane visibility cleanly.
  await app.press("Open in terminal");
  await app.waitFor("Terminal view active");
});
