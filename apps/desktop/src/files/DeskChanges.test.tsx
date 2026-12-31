import { type App, expect, open, type OpenOptions, test } from "nsh/test";

import { changeReader, linePicks, scrollPlace } from "./changes-sheet.ts";
import { patchSelection, readPatch, splitPatch } from "./patch-lines.ts";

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

test("a late changes read cannot replace a newer patch with the same counts", async () => {
  const entry = {
    path: LAYOUT,
    name: "layout.ts",
    dir: "src/panes",
    status: "M" as const,
    added: 1,
    removed: 1,
    untracked: false,
    binary: false,
  };
  let finish: (text: string) => void = () => undefined;
  const reader = changeReader(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  reader.load(entry);
  const current = "@@ -1 +1 @@\n-old\n+new\n";
  reader.put(entry, current);
  finish("@@ -1 +1 @@\n-old\n+stale\n");
  await Promise.resolve();
  await Promise.resolve();
  expect(reader.piecesOf(entry.path)).toEqual(splitPatch(current));
});

test("an older scroll measurement cannot reopen a file during a later scroll", async () => {
  let report: (path: string) => void = () => undefined;
  let measuring: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    measuring = resolve;
  });
  const place = scrollPlace(
    () =>
      new Promise((resolve) => {
        report = resolve;
        measuring();
      }),
  );
  const opened: string[] = [];
  place.scrolled((path) => opened.push(path));
  await started;
  place.scrolled((path) => opened.push(path));
  report(LAYOUT);
  await Promise.resolve();
  expect(opened).toEqual([]);
  place.moveTo(DROP);
});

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

test("a long change is cut into pieces that hold the same lines", () => {
  const signs = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) => `+line ${from + index}`);
  const whole = [
    "--- a/x.ts",
    "+++ b/x.ts",
    "@@ -3,2 +3,2 @@ head",
    " keep",
    "-old",
    "+new",
    "@@ -20,2 +20,52 @@",
    " before",
    ...signs(21, 70),
    " after",
    "\\ No newline at end of file",
    "",
  ].join("\n");
  const pieces = splitPatch(whole);
  const [first, second, ...rest] = pieces;
  // The 15 lines between the hunks are said once, and no piece adds lines hidden before it.
  expect([first?.gaps, second?.gaps]).toEqual([[2], [15]]);
  expect(rest.length).toBeGreaterThan(1);
  for (const { gaps, continued } of rest) expect([gaps, continued]).toEqual([[0], true]);
  expect(pieces.flatMap((piece) => piece.new.map(({ number }) => number))).toEqual([
    3,
    4,
    ...Array.from({ length: 52 }, (_, index) => 20 + index),
  ]);
  expect(pieces.flatMap((piece) => piece.old.map(({ number }) => number))).toEqual([3, 4, 20, 21]);
  // Each piece is a patch that reads the same on its own, but for what is hidden before it.
  for (const { patch, old, new: next, rows } of pieces) {
    const { gaps: _, ...lines } = readPatch(patch);
    expect(lines).toEqual({ old, new: next, rows });
  }
  expect(pieces.at(-1)?.patch.endsWith(" after\n\\ No newline at end of file\n")).toBe(true);
  expect(splitPatch("")).toEqual([]);
});

test("removed lines and the ones in their place stay in one piece", () => {
  const block = (sign: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${sign}line ${index}`);
  const cut = (count: number) =>
    splitPatch(
      [`@@ -1,${count} +1,${count} @@`, ...block("-", count), ...block("+", count), ""].join("\n"),
    ).map(({ rows }) => rows);
  // Rows count the header of each piece.
  expect(cut(15)).toEqual([31]);
  expect(cut(30)[0]).toBe(15);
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

test("a pressed file stays where it is in the list, and the keys bring the next one into view", async () => {
  const app = await openChanges("heavy");
  const at = (index: number) => app.layout(row(`src/heavy/file-${index}.ts`));
  await app.waitFor(diff("src/heavy/file-0.ts"));
  const list = app.layout("id:changes-sheet-list");
  const before = at(12);
  await app.press(row("src/heavy/file-12.ts"));
  await app.waitFor("open src/heavy/file-12.ts");
  await app.wait(100);
  expect(at(12)?.y).toBe(before?.y);
  for (let index = 13; index <= 20; index += 1) {
    await press(app, "down");
    await app.waitFor(`open src/heavy/file-${index}.ts`);
  }
  await app.wait(100);
  const last = at(20);
  if (!last || !list) throw new Error("the row and the list are on screen");
  expect(last.y + last.height).toBeGreaterThan(list.y + list.height - 60);
  expect(last.y + last.height).toBeLessThan(list.y + list.height + 1);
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

test("only the lines near the view of a long change are made", async () => {
  const app = await openChanges("heavy");
  await app.waitFor(diff("src/heavy/file-0.ts"));
  // Every added line has its own mark, and a file here has 450 of them.
  const made = () => app.texts().filter((text) => text === "+").length;
  expect(made()).toBeGreaterThan(30);
  expect(made()).toBeLessThan(200);
  await app.press(row("src/heavy/file-9.ts"));
  await app.waitFor(diff("src/heavy/file-9.ts"));
  await app.wait(500);
  expect(made()).toBeLessThan(200);
});

test("a line of a later piece is picked by its number in the file", async () => {
  const app = await openChanges("ready");
  await app.press(row(DROP));
  await app.waitFor(diff(`${DROP}#1`));
  await app.press("30");
  await app.press("id:file-peek-copy-selection");
  expect(app.clipboard()).toBe("export const zone29 = 29;");
});

test("a drag and a Shift-press on the line numbers go on in another piece", () => {
  const lines = Array.from({ length: 40 }, (_, index) => `+line ${index + 1}`);
  const pieces = splitPatch(["@@ -0,0 +1,40 @@", ...lines, ""].join("\n"));
  const [first, second] = pieces;
  if (!first || !second) throw new Error("40 lines are more than one piece");
  const shown: (string | undefined)[] = [];
  const picks = linePicks(
    () => pieces,
    (_, selection) =>
      shown.push(selection ? `${selection.range.start}-${selection.range.end}` : undefined),
  );
  const line = (number: number) => ({ side: "new" as const, start: number, end: number });

  // A row counts the header, also where it is hidden.
  const last = first.new.length;
  picks.pressed("a", line(3));
  picks.moved("a", first, last, true);
  picks.moved("a", second, 3, true);
  picks.moved("b", second, 9, true);
  picks.released("a", second, 2, false);
  picks.moved("a", second, 9, true);
  expect(shown).toEqual(["3-3", `3-${last}`, `3-${last + 3}`, `3-${last + 2}`]);
  expect(picks.of("b")).toBe(null);

  picks.pressed("a", line(last + 8));
  picks.released("a", second, 8, true);
  expect(picks.of("a")).toMatchObject({ side: "new", start: 3, end: last + 8 });
  picks.pressed("a", line(1));
  picks.released("a", first, 1, true);
  expect(picks.of("a")).toMatchObject({ start: 1, end: 3 });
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
