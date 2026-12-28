import { expect, open, test } from "nsh/test";

const FILTER = "id:sidebar-computer-filter";
const DOT = "id:sidebar-computer-filter-dot";
const COMPUTER = (id: string) => `id:sidebar-row-computer:${id}`;
const AGENT = "id:sidebar-row-agent:terminal:mini:core-fixture:t1";

const openFilter = () =>
  open("./DeskSidebar.filter.fixture.tsx", { width: 640, height: 900, platform: "macos" });

test("the sidebar lists one computer, and its filter says that somebody waits on another", async () => {
  const app = await openFilter();
  expect([app.shows(COMPUTER("local")), app.shows(COMPUTER("mini"))]).toEqual([true, false]);
  expect(app.shows(AGENT)).toBe(false);
  expect(app.shows(DOT)).toBe(true);

  await app.press(FILTER);
  expect(app.menu()?.map((item) => item.label)).toEqual([
    "All computers",
    "This computer",
    "Mini (1 needs you)",
  ]);
  await app.chooseMenuItem("Mini (1 needs you)");
  await app.waitFor(AGENT);
  expect([app.shows(COMPUTER("local")), app.shows(DOT)]).toEqual([false, false]);
  // Shown alone it is open, although the Space in front is on this computer.
  await app.waitFor("Space on Mini");
});

test("the menu of a computer lists it alone, or all of them again", async () => {
  const app = await openFilter();
  await app.rightClick(COMPUTER("local"));
  await app.chooseMenuItem("Show all computers");
  await app.waitFor(COMPUTER("mini"));
  await app.rightClick(COMPUTER("mini"));
  await app.chooseMenuItem("Show only Mini");
  await app.waitUntil(() => !app.shows(COMPUTER("local")));
});

test("Bots lists the Bots of every computer, whatever the filter says", async () => {
  const app = await openFilter();
  await app.press("id:open-bots");
  expect(app.shows(FILTER)).toBe(false);
  // One on this computer, and one on another that is offline.
  await app.waitFor("Iris");
  await app.waitFor("MacBook Pro is offline");
});
