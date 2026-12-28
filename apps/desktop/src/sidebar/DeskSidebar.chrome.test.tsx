import { type App, expect, open, test } from "nsh/test";

import { rowKeyAction } from "./sidebar-row.ts";

const COMPUTER = "id:sidebar-row-computer:local";
const SPACE = "id:sidebar-row-space:local:core-fixture:space-1";
const BOTS_LABEL = "id:sidebar-group-label-bots";

const openSidebar = () =>
  open("./DeskSidebar.chrome.fixture.tsx", { width: 232, height: 900, platform: "macos" });

/** The same sidebar with its Bots in front. */
async function openBots() {
  const app = await openSidebar();
  await app.press("id:fixture-bots");
  await app.waitFor("id:sidebar-row-bot:bot-iris");
  return app;
}

async function chooseFromMenu(app: App, target: string, label: string) {
  await app.rightClick(target);
  await app.chooseMenuItem(label);
}

test("the row of a Computer folds and opens it, and says so to assistive technology", async () => {
  const app = await openSidebar();
  const expanded = () => app.accessibility(COMPUTER)?.expanded;
  expect(expanded()).toBe(true);
  expect(app.shows(SPACE)).toBe(true);

  await app.press(COMPUTER);
  expect(expanded()).toBe(false);
  expect(app.shows(SPACE)).toBe(false);
  await app.press(COMPUTER);
  expect(expanded()).toBe(true);
  expect(app.shows(SPACE)).toBe(true);
});

// The headless app gives keys to inputs and shortcuts only, so this is the rule the row follows.
test("the keyboard folds and opens the row of a Computer", () => {
  expect(["Enter", " ", "ArrowRight", "ArrowLeft", "a"].map(rowKeyAction)).toEqual([
    "open",
    "open",
    "unfold",
    "fold",
    null,
  ]);
});

test("Show hidden Bots brings every Bot back, and one that needs you is never away", async () => {
  const app = await openBots();
  const bots = ["bot-sentry", "bot-pr", "bot-deps"].map((id) => `id:sidebar-row-bot:${id}`);
  await app.rightClick(BOTS_LABEL);
  expect(app.menu()?.map((entry) => [entry.label, entry.disabled])).toEqual([
    ["New Bot", false],
    ["Show hidden Bots", true],
  ]);
  await app.closeMenu();

  for (const bot of bots) {
    await chooseFromMenu(app, bot, "Hide");
    expect(app.shows(bot)).toBe(false);
  }
  // The number on the icon leads to its row.
  await chooseFromMenu(app, "id:sidebar-row-bot:bot-iris", "Hide");
  expect(app.shows("id:sidebar-row-bot:bot-iris")).toBe(true);

  await chooseFromMenu(app, BOTS_LABEL, "Show hidden Bots");
  for (const bot of bots) expect(app.shows(bot)).toBe(true);
});

test("a Bot is deleted after one question, which stays when it did not work", async () => {
  const app = await openBots();
  const iris = "id:sidebar-row-bot:bot-iris";
  await chooseFromMenu(app, iris, "Delete…");
  await app.waitFor("Delete Iris?");
  await app.waitFor(
    "Its Tasks are assigned to you. Work in progress continues. Its conversation and memory are deleted.",
  );
  await app.press("id:question-cancel");
  await app.waitUntil(() => !app.shows("id:question"));
  expect(app.shows(iris)).toBe(true);

  await chooseFromMenu(app, iris, "Delete…");
  await app.press("id:question-confirm");
  await app.waitFor("The computer did not answer. Try again.");
  expect(app.shows(iris)).toBe(true);
  await app.press("id:question-confirm");
  await app.waitUntil(() => !app.shows("id:question"));
  expect(app.shows(iris)).toBe(false);
});

test("a Bot whose computer is offline cannot be deleted, and its menu says why", async () => {
  const app = await openBots();
  await app.rightClick("id:sidebar-row-bot:bot-pr");
  const last = app.menu()?.at(-1);
  expect([last?.label, last?.disabled]).toEqual(["Delete… (offline)", true]);
});

test("the row of a Computer says which side needs an update, and tries again", async () => {
  const app = await openSidebar();
  const row = (status: string) => `id:sidebar-row-computer:${status}`;
  const says = (status: string) => app.accessibility(row(status))?.label;
  expect(says("update_computer")).toBe("vps, Needs an update");
  expect(says("update_app")).toBe("vps, Update Sigo");
  expect(says("connecting")).toBe("vps, Syncing");
  expect(says("refused")).toBe("vps, Unable to access");
  expect(says("offline")).toBe("vps, Offline");

  for (const status of ["update_computer", "update_app"]) {
    await app.hover(row(status));
    await app.press(`id:sidebar-retry-computer:${status}`);
  }
  expect(app.shows("Retried: update_computer update_app")).toBe(true);
  expect(app.shows("Settings: general")).toBe(false);

  // This app is the old one, so its row goes to its update.
  await app.press(row("update_app"));
  expect(app.shows("Settings: general")).toBe(true);

  await app.hover(row("connecting"));
  expect(app.shows("id:sidebar-retry-computer:connecting")).toBe(false);
});
