import { expect, open, test } from "nsh/test";

const ROW = "id:palette-row-search-all";

// The native index answers. It is empty, so no name is on any computer.
async function openRange(query = "") {
  const app = await open("./PaletteRange.fixture.tsx", {
    width: 900,
    height: 700,
    platform: "macos",
    storage: { sigo_fixture_query: query },
  });
  await app.waitFor("id:palette-range");
  return app;
}

test("a search starts on the listed computer, and its last row searches all with the same words", async () => {
  const app = await openRange();
  expect(app.shows("This computer")).toBe(true);
  expect(app.shows(ROW)).toBe(false);
  await app.type("id:command-palette-input", "zzzz");
  await app.waitFor(ROW);
  expect(app.shows("id:palette-foot-choose")).toBe(true);

  await app.press(ROW);
  await app.waitFor("No results found");
  expect([app.shows("All computers"), app.shows(ROW)]).toEqual([true, false]);
  // The words stay in the field.
  expect(app.value("id:command-palette-input")).toBe("zzzz");
});

test("opened with words, it searches every computer for them", async () => {
  const app = await openRange("payout");
  await app.waitFor("All computers");
  expect(app.value("id:command-palette-input")).toBe("payout");
});

test("the button in the search field widens the search and narrows it again", async () => {
  const app = await openRange();
  await app.type("id:command-palette-input", "zzzz");
  await app.press("id:palette-range");
  expect(app.menu()?.map((item) => item.label)).toEqual(["This computer", "All computers"]);
  await app.chooseMenuItem("All computers");
  await app.waitUntil(() => !app.shows(ROW));
  await app.press("id:palette-range");
  await app.chooseMenuItem("This computer");
  await app.waitFor(ROW);
});
