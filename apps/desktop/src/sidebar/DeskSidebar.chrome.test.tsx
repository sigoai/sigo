import { type App, expect, open, test } from "nsh/test";

import { rowKeyAction } from "./sidebar-row.ts";

const COMPUTER = "id:sidebar-row-computer:local";
const SPACE = "id:sidebar-row-space:local:core-fixture:space-1";
const BOTS_LABEL = "id:sidebar-group-label-bots";

const openSidebar = () =>
  open("./DeskSidebar.chrome.fixture.tsx", { width: 264, height: 900, platform: "macos" });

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

test("Show hidden Bots brings every Bot back, also when all of them are hidden", async () => {
  const app = await openSidebar();
  const bots = ["bot-iris", "bot-sentry", "bot-pr"].map((id) => `id:sidebar-row-bot:${id}`);
  await app.rightClick(BOTS_LABEL);
  expect(app.menu()?.map((entry) => entry.label)).toEqual(["New Bot"]);
  await app.closeMenu();

  for (const bot of bots) {
    await chooseFromMenu(app, bot, "Hide from sidebar");
    expect(app.shows(bot)).toBe(false);
  }
  expect(app.shows(BOTS_LABEL)).toBe(true);

  await chooseFromMenu(app, BOTS_LABEL, "Show hidden Bots");
  for (const bot of bots) expect(app.shows(bot)).toBe(true);
});
