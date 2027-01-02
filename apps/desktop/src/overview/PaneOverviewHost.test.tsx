import { type App, expect, open, test } from "nsh/test";
import type { LayoutCommand, PaneWordsVm } from "sigo-native";

async function openHost(readPaneWords: () => PaneWordsVm[] = () => []) {
  const sent: LayoutCommand[] = [];
  const palette: string[] = [];
  const app = await open("./PaneOverviewHost.fixture.tsx", {
    width: 1440,
    height: 900,
    // Headless runs send plain keys to a focused view on Linux only.
    platform: "linux",
    modules: {
      "sigo-native": {
        "SigoProjection.readPaneWords": readPaneWords,
        "SigoLayout.dispatch": (intent: LayoutCommand) => {
          sent.push(intent);
          return {};
        },
        "SigoShortcuts.openPalette": (scope: string, pane: string, query: string) => {
          palette.push(`${scope} ${query} ${pane}`);
          return {};
        },
      },
    },
  });
  return { app, sent, palette };
}

const OVERVIEW = "id:pane-overview";
const run = (app: App, step: string) => app.press(`id:do-${step}`);

test("Command twice opens it, and twice again closes it", async () => {
  const { app } = await openHost();
  expect(app.shows(OVERVIEW)).toBe(false);
  await run(app, "twice");
  expect(app.shows(OVERVIEW)).toBe(true);
  await run(app, "twice");
  expect(app.shows(OVERVIEW)).toBe(false);
});

test("with the switch off only the command opens it", async () => {
  const { app } = await openHost();
  await run(app, "off");
  await run(app, "twice");
  expect(app.shows(OVERVIEW)).toBe(false);
  await run(app, "command");
  expect(app.shows(OVERVIEW)).toBe(true);
});

test("a letter goes to its pane and closes it, and Return goes back to the pane before", async () => {
  const { app, sent } = await openHost();
  await run(app, "focus-p1");
  await run(app, "command");
  await app.keyboard.press("enter");
  await run(app, "command");
  await app.keyboard.press("d");
  expect(app.shows(OVERVIEW)).toBe(false);
  expect(sent).toEqual([
    { type: "focusPane", paneId: "p5" },
    { type: "focusPane", paneId: "p3" },
  ]);
});

test("it stays after a close, with the letters of the others and the keyboard", async () => {
  const { app, sent } = await openHost();
  await run(app, "focus-p1");
  await run(app, "command");
  await app.hover("id:overview-card-p1");
  await app.press("id:overview-close-p1");
  expect(sent).toEqual([{ type: "closePane", paneId: "p1" }]);
  await run(app, "close-p1");
  expect(app.shows("5 panes")).toBe(true);
  await app.keyboard.press("d");
  expect(sent.at(-1)).toEqual({ type: "focusPane", paneId: "p3" });
});

test("it goes when another pane comes to the front in some other way", async () => {
  const { app } = await openHost();
  await run(app, "command");
  await run(app, "focus-p1");
  expect(app.shows(OVERVIEW)).toBe(false);
});

test("the Command palette and Settings take its place, and Command twice leaves them alone", async () => {
  const { app } = await openHost();
  await run(app, "command");
  await run(app, "palette");
  expect(app.shows(OVERVIEW)).toBe(false);
  await run(app, "twice");
  expect(app.shows(OVERVIEW)).toBe(false);
  await run(app, "palette");
  await run(app, "twice");
  expect(app.shows(OVERVIEW)).toBe(true);
  await run(app, "settings");
  expect(app.shows(OVERVIEW)).toBe(false);
  await run(app, "command");
  expect(app.shows(OVERVIEW)).toBe(false);
});

test("it does not open over a question", async () => {
  const { app } = await openHost();
  await run(app, "ask-twice");
  await app.wait(100);
  expect(app.shows("End it?")).toBe(true);
  expect(app.shows(OVERVIEW)).toBe(false);
});

test("a search without a match goes on in the Command palette", async () => {
  const { app, palette } = await openHost();
  await run(app, "command");
  await app.keyboard.press("/");
  await app.type("id:overview-search", "invoice");
  await app.keyboard.press("enter");
  expect(palette).toEqual(["all invoice p5"]);
  expect(app.shows(OVERVIEW)).toBe(false);
});

test("the cards say what was asked last, read again each time it opens", async () => {
  let reads = 0;
  const { app } = await openHost(() => {
    reads += 1;
    return [{ paneId: "p4", asked: `Question ${reads}`, lastLine: null }];
  });
  expect(reads).toBe(0);
  await run(app, "command");
  await app.waitFor("You: Question 1");
  await run(app, "command");
  await run(app, "command");
  await app.waitFor("You: Question 2");
  expect(reads).toBe(2);
});

test("a Computer that cannot say what was asked still shows every pane", async () => {
  const { app, sent } = await openHost(() => {
    throw new Error("offline");
  });
  await run(app, "command");
  expect(app.shows(OVERVIEW)).toBe(true);
  await app.keyboard.press("d");
  expect(sent).toEqual([{ type: "focusPane", paneId: "p3" }]);
});

test("a close during a search keeps the search and its keys", async () => {
  const { app, sent } = await openHost();
  await run(app, "focus-p1");
  await run(app, "command");
  await app.keyboard.press("/");
  await app.type("id:overview-search", "relay");
  await app.hover("id:overview-card-p1");
  await app.press("id:overview-close-p1");
  await run(app, "close-p1");
  expect(app.shows("id:overview-key-p2")).toBe(false);
  await app.keyboard.press("escape");
  expect(app.shows("5 panes")).toBe(true);
  expect(sent).toEqual([{ type: "closePane", paneId: "p1" }]);
});

test("the pane before is still known after a visit to another Space", async () => {
  const { app, sent } = await openHost();
  for (const step of ["focus-p4", "focus-p1", "other-space", "focus-p1"]) await run(app, step);
  await run(app, "command");
  await app.keyboard.press("enter");
  expect(sent).toEqual([{ type: "focusPane", paneId: "p4" }]);
});

test("what was asked is gone once the overview closes", async () => {
  let reads = 0;
  const { app } = await openHost(() => {
    reads += 1;
    if (reads > 1) throw new Error("offline");
    return [{ paneId: "p4", asked: "The secret", lastLine: null }];
  });
  await run(app, "command");
  await app.waitFor("You: The secret");
  await run(app, "command");
  await run(app, "command");
  expect(app.shows("You: The secret")).toBe(false);
});
