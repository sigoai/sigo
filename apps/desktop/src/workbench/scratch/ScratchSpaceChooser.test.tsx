import { expect, open, test } from "nsh/test";

test("Scratch Space chooser lists Spaces, retries failures, cancels, and shows offline/empty states", async () => {
  const app = await open("./ScratchSpaceChooser.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
  });
  await app.waitFor("id:scratch-space-chooser");
  expect(app.shows("Choose a Space for Scratch")).toBe(true);
  expect(app.shows("sigo")).toBe(true);
  expect(app.shows("payments")).toBe(true);

  // First selection fails inline actionably; Retry succeeds and reports the selected Space.
  await app.press("id:scratch-space-option-space-2");
  await app.waitFor("id:scratch-space-error");
  expect(app.shows("Could not reach the Space. Try again.")).toBe(true);
  await app.press("id:scratch-space-retry");
  await app.waitFor("text:open:space-2");
  expect(app.shows("id:scratch-space-chooser")).toBe(false);

  // Reopen and cancel without selecting.
  await app.press("id:chooser-reopen");
  await app.waitFor("id:scratch-space-chooser");
  await app.press("id:scratch-space-cancel");
  await app.waitFor("text:cancel");

  // Empty and offline states stay actionable.
  await app.press("id:chooser-make-empty");
  await app.press("id:chooser-reopen");
  await app.waitFor("id:scratch-space-empty");
  expect(
    app.shows(
      "No Spaces are available for Scratch. Open or create a Space in the Workbench, then try again.",
    ),
  ).toBe(true);
  await app.press("id:scratch-space-cancel");

  await app.press("id:chooser-make-offline");
  await app.press("id:chooser-reopen");
  await app.waitFor("id:scratch-space-offline");
  expect(app.shows("This computer is offline. Reconnect to choose a Space.")).toBe(true);
});
