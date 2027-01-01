import { type App, expect, open, test } from "nsh/test";

const openSidebar = async () => {
  const app = await open("./DeskSidebar.fixture.tsx", {
    platform: "macos",
    width: 264,
    // The bar of the selection covers no row.
    height: 980,
  });
  await app.waitFor("id:sidebar-agents");
  return app;
};
const agent = (terminalId: string) => `id:sidebar-row-agent:terminal:local:core:${terminalId}`;
const METRICS = "id:sidebar-row-agent:terminal:tokyo:core:metrics";
const SPACE = "id:sidebar-row-space:local:core-fixture:space-1";
const bar = "id:sidebar-selection";
const cancel = async (app: App) => {
  await app.press("id:question-cancel");
  await app.waitUntil(() => !app.shows("id:question"));
};
const clickWith = async (app: App, key: string, target: string) => {
  await app.keyboard.down(key);
  await app.press(target);
  await app.keyboard.up(key);
};

test("sidebar selection: an agent keeps its time under the pointer and is deleted from its menu", async () => {
  const app = await openSidebar();
  const time = "id:sidebar-extra-agent:terminal:local:core:review";
  await app.waitFor(time);
  await app.hover(SPACE);
  await app.waitFor("id:sidebar-add-space:local:core-fixture:space-1");
  await app.hover(agent("review"));
  // The pointer has moved on once the `+` of the Space is gone.
  await app.waitUntil(() => !app.shows("id:sidebar-add-space:local:core-fixture:space-1"));
  expect(app.shows(time)).toBe(true);
  expect(app.shows("label:Delete Review MR 769")).toBe(false);
  await app.rightClick(agent("review"));
  await app.chooseMenuItem("Delete…");
  await app.waitFor("Delete Review MR 769?");
  const lost = "It is still working. What it shows is lost, and the files it changed stay.";
  expect(app.shows(lost)).toBe(true);
  await cancel(app);
});

test("sidebar selection: several agents are deleted after one question", async () => {
  const app = await openSidebar();
  await app.press(agent("slow"));
  await app.waitFor("label:Last action: openTarget local:core:slow");
  await clickWith(app, "shift", METRICS);
  // A helper in view is one of them. The ones of Bots between them stay out of it.
  await app.waitFor("6 selected");
  expect(app.shows("label:Last action: openTarget local:core:slow")).toBe(true);
  // The Space in front still says where you are.
  expect(app.accessibility(SPACE)?.selected).toBe(true);
  await clickWith(app, "cmd", agent("slow"));
  await app.waitFor("5 selected");
  expect(app.accessibility(agent("slow"))?.selected).toBe(false);
  await clickWith(app, "cmd", METRICS);
  await app.waitFor("4 selected");

  await app.rightClick(agent("review"));
  const labels = ["Pin", "Mark as read", "Remind in 1 hour", "Delete 4…"];
  expect(app.menu()?.map((item) => item.label)).toEqual(labels);
  await app.chooseMenuItem("Delete 4…");
  await app.waitFor("Delete 4 agents?");
  const lost =
    "2 of them are still working. What they show is lost, and the files they changed stay.";
  expect(app.shows(lost)).toBe(true);
  await cancel(app);

  await app.press("id:sidebar-selection-clear");
  await app.waitUntil(() => !app.shows(bar));
});

test("sidebar selection: it has its keys and goes with what is out of view", async () => {
  const app = await openSidebar();
  await clickWith(app, "cmd", agent("slow"));
  await clickWith(app, "cmd", agent("review"));
  await app.waitFor("2 selected");
  await app.keyboard.press("cmd+backspace");
  await app.waitFor("Delete 2 agents?");
  await cancel(app);

  await app.press("id:sidebar-fold-group:working");
  await app.waitFor("1 selected");
  await app.press("id:sidebar-fold-group:working");
  await app.waitFor(agent("review"));
  expect(app.shows("1 selected")).toBe(true);
  await clickWith(app, "cmd", agent("t1"));
  await app.waitFor("2 selected");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows(bar));
});

test("sidebar selection: another row lets go of it", async () => {
  const app = await openSidebar();
  await clickWith(app, "cmd", agent("slow"));
  await clickWith(app, "cmd", agent("t1"));
  await app.waitFor("2 selected");
  await app.rightClick(agent("audit"));
  expect(app.menu()?.[0]?.label).toBe("Rename");
  await app.waitUntil(() => !app.shows(bar));

  await clickWith(app, "cmd", agent("slow"));
  await app.waitFor("1 selected");
  await app.press(agent("audit"));
  await app.waitUntil(() => !app.shows(bar));
  expect(app.shows("label:Last action: openTarget local:core:audit")).toBe(true);
});

test("sidebar selection: agents without a tab are one folded row, not in the number", async () => {
  const app = await openSidebar();
  const head = "id:sidebar-fold-group:without-tab";
  expect(app.shows("label:Without a tab, 2")).toBe(true);
  expect(app.shows(agent("left-1"))).toBe(false);
  expect(app.accessibility("id:sidebar-agents-count")?.name).toBe("9");
  await app.rightClick(head);
  await app.chooseMenuItem("Delete all 2…");
  await app.waitFor("Delete 2 agents?");
  await cancel(app);
  await app.press(head);
  await app.waitFor(agent("left-1"));
});
