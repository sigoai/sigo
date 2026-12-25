import { type App, expect, open, type OpenOptions, test } from "nsh/test";

import { patchSelection, readPatch } from "./patch-lines.ts";

const LAYOUT = "src/panes/layout.ts";
const DROP = "src/panes/drop.ts";

async function openChanges(
  changes: string,
  width: "wide" | "narrow" = "wide",
  options: OpenOptions = {},
) {
  return open("./DeskChanges.fixture.tsx", {
    ...options,
    width: 1440,
    height: 900,
    colorScheme: "dark",
    reducedMotion: true,
    platform: "linux",
    storage: {
      sigo_fixture_state: JSON.stringify({ changes, width }),
      sigo_fixture_theme: "dark",
    },
  });
}

const row = (path: string) => `id:changes-sheet-row-${path}`;
const diff = (path: string) => `id:changes-sheet-diff-${path}`;

async function press(app: App, ...keys: string[]) {
  for (const key of keys) await app.keyboard.press(key);
}

test("a patch says which lines it hides and what number each line has", () => {
  const patch = readPatch(
    [
      "--- a/x.sql",
      "+++ b/x.sql",
      "@@ -3,3 +3,2 @@ head",
      " keep",
      "--- a comment",
      " after",
      "@@ -20 +19,2 @@",
      "-old",
      "+new",
      "+++ more",
      "\\ No newline at end of file",
      "",
    ].join("\n"),
  );
  expect(patch.gaps).toEqual([2, 14]);
  expect(patch.rows).toBe(8);
  expect(patchSelection(patch, { side: "old", start: 1, end: 2 })).toEqual({
    range: { start: 4, end: 5 },
    text: "-- a comment\nafter",
  });
  expect(patchSelection(patch, { side: "new", start: 2, end: 3 })).toEqual({
    range: { start: 19, end: 20 },
    text: "new\n++ more",
  });
  expect(patchSelection(patch, { side: "new", start: 9, end: 9 })).toBe(null);
});

test("a new file hides no lines before its first one", () => {
  expect(readPatch("--- /dev/null\n+++ b/a\n@@ -0,0 +1,2 @@\n+a\n+b\n").gaps).toEqual([0]);
});

test("the sheet lists every change and shows them one under the other", async () => {
  const app = await openChanges("ready");
  await app.waitFor(diff(LAYOUT));
  expect(app.shows("id:changes-sheet-list")).toBe(true);
  expect(app.shows("40 unchanged lines")).toBe(true);
  expect(app.shows(diff(DROP))).toBe(true);
  await app.press(row("src/legacy.ts"));
  await app.waitFor("open src/legacy.ts");
  await app.waitFor(diff("src/legacy.ts"));
  // A deleted file has nothing but its change.
  expect(app.shows("id:file-peek-tab-file")).toBe(false);
});

test("File shows the whole file, and the next file its changes again", async () => {
  const app = await openChanges("ready");
  await app.waitFor(diff(LAYOUT));
  await app.press("id:file-peek-tab-file");
  await app.waitFor("id:file-peek-code");
  expect(app.shows("id:changes-sheet-body")).toBe(false);
  await app.press(row(DROP));
  await app.waitFor("id:changes-sheet-body");
});

test("the arrow keys go through the files and Escape closes the sheet", async () => {
  const app = await openChanges("ready");
  await app.waitFor(diff(LAYOUT));
  await press(app, "down");
  await app.waitFor(`open ${DROP}`);
  await press(app, "up");
  await app.waitFor(`open ${LAYOUT}`);
  await press(app, "escape");
  await app.waitFor("closed");
});

test("a press outside the sheet closes it", async () => {
  const app = await openChanges("ready");
  await app.waitFor(diff(LAYOUT));
  await app.press("id:file-peek-scrim", { position: { x: 1400, y: 500 } });
  await app.waitFor("closed");
});

test("a narrow window steps through the files in the header", async () => {
  const app = await openChanges("ready", "narrow");
  await app.waitFor("1 of 5");
  expect(app.shows("id:changes-sheet-list")).toBe(false);
  expect(app.shows("id:file-peek-open-as-pane")).toBe(false);
  await app.press("id:changes-sheet-next");
  await app.waitFor("2 of 5");
});

test("a large change is read only when asked for", async () => {
  const app = await openChanges("many");
  await app.press("id:changes-sheet-show-src/generated.ts");
  await app.waitFor(diff("src/generated.ts"));
});

test("a long change is made over several frames, not all at once", async () => {
  const app = await openChanges("heavy", "wide", { clock: {} });
  await app.waitFor(diff("src/heavy/file-0.ts"));
  // Every added line has its own mark.
  const made = () => app.texts().filter((text) => text === "+").length;
  app.clock?.pause();
  await app.press(row("src/heavy/file-9.ts"));
  await app.waitFor(diff("src/heavy/file-9.ts"));
  const first = made();
  await app.clock?.runFor(1_000);
  expect(made() - first).toBeGreaterThan(300);
});

test("a change that could not be read can be tried again", async () => {
  const app = await openChanges("failed");
  await app.waitFor(`id:changes-sheet-retry-${LAYOUT}`);
  await app.press("id:answer");
  await app.press(`id:changes-sheet-retry-${LAYOUT}`);
  await app.waitFor(diff(LAYOUT));
});

test("the sheet says so when everything is committed while it is open", async () => {
  const app = await openChanges("ready");
  await app.waitFor(diff(LAYOUT));
  await app.press("id:commit-all");
  await app.waitFor("id:changes-sheet-clean");
  expect(app.shows("id:changes-sheet-list")).toBe(false);
});

test("a file opened from the Files list stays a peek of one file", async () => {
  const app = await openChanges("ready");
  await app.waitFor(diff(LAYOUT));
  await press(app, "escape");
  await app.waitFor("closed");
  await app.press("id:open-from-files");
  await app.waitFor(`open ${DROP}`);
  await app.waitFor("id:file-peek-code");
  expect(app.shows("id:changes-sheet-list")).toBe(false);
});
