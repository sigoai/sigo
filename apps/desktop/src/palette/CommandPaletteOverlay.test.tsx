import { expect, open, test } from "nsh/test";

test("renders native Command palette with search, commands, and footer hints", async () => {
  const app = await open("./CommandPaletteOverlay.fixture.tsx");
  await app.waitFor("esc Close");
  expect(app.shows("⌘K Actions")).toBe(true);
  expect(app.shows("↑↓ Select")).toBe(true);
});
