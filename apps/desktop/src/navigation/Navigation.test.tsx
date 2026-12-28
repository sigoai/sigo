import { type App, expect, open, test } from "nsh/test";

const openNavigation = () =>
  open("./Navigation.fixture.tsx", { width: 640, height: 720, platform: "macos" });
const icon = (place: string) => `id:navigation-${place}`;
const list = (place: string) => `id:sidebar-list-${place}`;
const did = (app: App) => app.accessibility("id:did")?.label?.replace(/^Did: /, "");
const selected = (app: App, target: string) => app.accessibility(target)?.selected;

test("the icons say what waits in each Place, and nothing at zero", async () => {
  const app = await openNavigation();
  const says = () =>
    ["bots", "terminals", "workspaces"].map((place) => app.accessibility(icon(place))?.label);
  expect(says()).toEqual(["Bots, 1 needs you", "Terminals, 2 need you", "Workspaces"]);
  expect(app.shows("id:navigation-workspaces-count")).toBe(false);

  await app.press("id:more-waits");
  expect(says()).toEqual(["Bots, 12 need you", "Terminals", "Workspaces, 1 needs you"]);
  expect(app.shows("id:navigation-terminals-count")).toBe(false);
});

test("an icon shows the list of its Place, and goes back to its page", async () => {
  const app = await openNavigation();
  expect([selected(app, icon("terminals")), app.shows(list("terminals"))]).toEqual([true, true]);

  await app.press(icon("workspaces"));
  expect(did(app)).toBe("open workspaces /?workspaces=open");
  expect(app.shows("id:sidebar-row-workspace:ws-payments")).toBe(true);
  expect(app.shows(list("terminals"))).toBe(false);
  // The other Place says what waits there, so only one of them is selected.
  expect([selected(app, icon("terminals")), selected(app, icon("workspaces"))]).toEqual([
    false,
    true,
  ]);

  await app.press("id:sidebar-row-workspace:ws-payments:Documents");
  await app.press(icon("bots"));
  expect(did(app)).toBe("open bot:bot-iris /?bot=bot-iris&env=env-local");
  await app.press("id:sidebar-row-bot:bot-sentry");
  await app.press(icon("workspaces"));
  expect(did(app)).toBe("select workspaces");
  expect(selected(app, "id:sidebar-row-workspace:ws-payments:Documents")).toBe(true);
  await app.press(icon("terminals"));
  await app.press(icon("bots"));
  // Not the Bot that was open last: this one waits for the person.
  expect(did(app)).toBe("select bot:bot-iris");
  expect(selected(app, "id:sidebar-row-bot:bot-iris")).toBe(true);
});

test("a step inside a page moves the row, and opens the Workspace it went to", async () => {
  const app = await openNavigation();
  await app.press(icon("workspaces"));
  expect(selected(app, "id:sidebar-row-workspace:ws-payments:Tasks")).toBe(true);

  await app.press("id:step");
  expect(selected(app, "id:sidebar-row-workspace:ws-crit:Documents")).toBe(true);
  expect(app.shows("id:sidebar-row-workspace:ws-payments:Tasks")).toBe(false);
  expect(app.accessibility("id:sidebar-row-workspace:ws-crit")?.expanded).toBe(true);

  await app.press("id:sidebar-row-my-explainers");
  expect(did(app)).toBe("open explainers /?explainers=list");
  // The pages of the Workspace stay listed, so no row moves.
  expect(app.shows("id:sidebar-row-workspace:ws-crit:Documents")).toBe(true);
  expect(selected(app, "id:sidebar-row-workspace:ws-crit:Documents")).toBe(false);
});

test("a change of Place builds no list again", async () => {
  const app = await openNavigation();
  const built = app.workCounts().mountItems;
  await app.press(icon("workspaces"));
  await app.press(icon("bots"));
  await app.press(icon("terminals"));
  const before = app.workCounts().mountItems;
  await app.press(icon("workspaces"));
  await app.press(icon("bots"));
  expect(app.shows(list("bots"))).toBe(true);
  expect(app.shows(list("workspaces"))).toBe(false);
  expect(app.workCounts().mountItems - before).toBeLessThan(built / 4);
});

test("a Workspace leads to its people and its settings from its menu", async () => {
  const app = await openNavigation();
  await app.press(icon("workspaces"));
  const row = "id:sidebar-row-workspace:ws-crit";
  await app.rightClick(row);
  expect(app.menu()?.map((item) => item.label)).toEqual(["Invite people…", "Workspace settings"]);
  await app.chooseMenuItem("Invite people…");
  expect(did(app)).toBe("open workspaces /?workspaces=ws-crit&workspaceSettings=members");
  await app.rightClick(row);
  await app.chooseMenuItem("Workspace settings");
  expect(did(app)).toBe("open workspaces /?workspaces=ws-crit&workspaceSettings=general");
});

test("the account has Settings in its menu, and a red dot while a device waits", async () => {
  const app = await openNavigation();
  const account = "id:navigation-account";
  expect(app.shows("id:navigation-settings")).toBe(false);
  await app.press(account);
  expect(app.menu()?.map((item) => item.label)).toEqual([
    "Zoe",
    "Settings",
    "Add phone…",
    "Sign out",
  ]);
  await app.chooseMenuItem("Settings");
  expect(did(app)).toBe("settings ");

  await app.press("id:device");
  await app.waitFor("id:navigation-account-notice");
  expect(app.accessibility(account)?.label).toBe("Account: Zoe, A device waits for approval");
  await app.press(account);
  await app.chooseMenuItem("Settings");
  expect(did(app)).toBe("settings devices");
});

test("signed out, the three icons stay, and Settings and Sign in are at the foot", async () => {
  const app = await openNavigation();
  await app.press("id:sign-out");
  await app.waitFor("id:navigation-settings");
  await app.press("id:navigation-settings");
  expect(did(app)).toBe("settings ");
  expect(app.accessibility("id:navigation-account")?.label).toBe("Sign in");
  await app.press("id:navigation-account");
  expect(did(app)).toBe("settings account");

  await app.press(icon("bots"));
  expect(did(app)).toBe("open bot:first /?bot=first&env=env-local");
  expect(app.accessibility("id:sidebar-group-add-bots")?.label).toBe("New Bot");
  await app.press(icon("workspaces"));
  expect(app.shows("Where a team keeps its work.")).toBe(true);
});

test("without Bots the icon leads to the page that makes the first one", async () => {
  const app = await openNavigation();
  await app.press("id:no-bots");
  await app.press(icon("bots"));
  expect(did(app)).toBe("open bot:first /?bot=first&env=env-local");
});
