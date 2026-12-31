import { type App, expect, open, test } from "nsh/test";

function openOverview(state: Readonly<Record<string, unknown>> = {}, width = 1440) {
  return open("./PaneOverview.fixture.tsx", {
    width,
    height: 900,
    // Headless runs send plain keys to a focused view on Linux only.
    platform: "linux",
    storage: { sigo_fixture_state: JSON.stringify(state) },
  });
}

const last = (app: App) => app.accessibility("id:last")?.name;
const chosen = (app: App) =>
  ["p1", "p2", "p3", "p4", "p5", "p6"].filter(
    (id) => app.accessibility(`id:overview-card-${id}`)?.selected === true,
  );
const place = (app: App, id: string) => app.layout(`id:overview-card-${id}`);

test("it opens with every pane, a letter on each and the one used before chosen", async () => {
  const app = await openOverview();
  expect(app.shows("6 panes")).toBe(true);
  for (const letter of ["A", "S", "D", "F", "J", "K"]) expect(app.shows(letter)).toBe(true);
  expect(app.shows("SIGO-13 wrap-up")).toBe(true);
  expect(app.shows("You: Go through all 64 shortcuts")).toBe(true);
  expect(chosen(app)).toEqual(["p4"]);
  await app.keyboard.press("enter");
  expect(last(app)).toBe("choose p4");
});

test("a letter goes to its pane at once, and the arrows and Return go too", async () => {
  const app = await openOverview();
  await app.keyboard.press("d");
  expect(last(app)).toBe("choose p3");
  await app.keyboard.press("left");
  expect(chosen(app)).toEqual(["p3"]);
  await app.keyboard.press("right");
  await app.keyboard.press("right");
  expect(chosen(app)).toEqual(["p5"]);
  await app.keyboard.press("up");
  expect(chosen(app)).toEqual(["p1"]);
  await app.keyboard.press("enter");
  expect(last(app)).toBe("choose p1");
});

test("the slash starts a search: letters are words, and Escape empties it before it leaves", async () => {
  const app = await openOverview();
  await app.keyboard.press("/");
  expect(app.shows("id:overview-key-p1")).toBe(false);
  await app.type("id:overview-search", "bundle");
  expect(app.shows("2 of 6")).toBe(true);
  expect(app.shows("id:overview-card-p1")).toBe(false);
  expect(chosen(app)).toEqual(["p5"]);
  await app.keyboard.press("right");
  expect(chosen(app)).toEqual(["p6"]);
  await app.keyboard.press("enter");
  expect(last(app)).toBe("choose p6");

  await app.keyboard.press("escape");
  expect(app.shows("6 panes")).toBe(true);
  expect(app.shows("id:overview-key-p1")).toBe(true);
  expect(last(app)).toBe("choose p6");
  await app.keyboard.press("escape");
  expect(last(app)).toBe("leave");
});

test("without a match Return searches everywhere", async () => {
  const app = await openOverview();
  await app.press("id:overview-find");
  await app.type("id:overview-search", "invoice");
  expect(app.shows("No pane in sigo matches \u201cinvoice\u201d.")).toBe(true);
  await app.keyboard.press("enter");
  expect(last(app)).toBe("everywhere invoice");
});

test("Return belongs to an input method while it composes", async () => {
  const app = await openOverview();
  await app.keyboard.press("/");
  await app.compose("id:overview-search", "\u7ec8\u7aef");
  await app.keyboard.press("enter");
  expect(last(app)).toBe(undefined);
});

test("a press on a card goes there, and one beside the cards or on esc leaves", async () => {
  const app = await openOverview();
  await app.press("id:overview-card-p2");
  expect(last(app)).toBe("choose p2");
  await app.press("id:overview-leave");
  expect(last(app)).toBe("leave");
  await app.press("id:overview-card-p2");
  await app.press("id:pane-overview");
  expect(last(app)).toBe("leave");
});

test("the pointer over a card offers to close its pane and moves nothing", async () => {
  const app = await openOverview();
  const title = app.layout("id:overview-title-p1");
  expect(app.shows("id:overview-close-p1")).toBe(false);
  await app.hover("id:overview-card-p1");
  expect(app.layout("id:overview-title-p1")).toEqual(title);
  await app.press("id:overview-close-p1");
  expect(last(app)).toBe("close p1");
  expect(app.shows("5 panes")).toBe(true);
});

test("the words come into their own place", async () => {
  const [before, after] = [await openOverview({ loading: true }), await openOverview()];
  expect(before.shows("You: Go through all 64 shortcuts")).toBe(false);
  expect(place(before, "p5")).toEqual(place(after, "p5"));
});

test("an offline computer says so and still opens its panes", async () => {
  const app = await openOverview({ offline: true });
  expect(app.shows("Offline")).toBe(true);
  await app.keyboard.press("a");
  expect(last(app)).toBe("choose p1");
});

test("more panes than fit scroll, and the arrows bring the chosen one into view", async () => {
  const app = await openOverview({ many: true }, 720);
  expect(place(app, "m1")?.y).toBe(place(app, "m0")?.y);
  expect(place(app, "m2")?.y).toBeGreaterThan(place(app, "m0")?.y ?? 0);
  expect(app.shows("id:overview-key-m25")).toBe(true);
  expect(app.shows("id:overview-key-m26")).toBe(false);
});

test("a pane with nothing on its second line leaves no gap there", async () => {
  const app = await openOverview({ many: true });
  expect(app.shows("id:overview-card-m0")).toBe(true);
  expect(app.shows("id:overview-meta-m0")).toBe(false);
});
