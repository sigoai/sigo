import { expect, test } from "nsh/test";
import type { SidebarBotsSliceVm, WaitingSliceVm, WebSurfaceSnapshot } from "sigo-native";

import { makeFixturePageSurface as page, makeFixtureWaiting } from "../shell/fixture-snapshots.ts";
import { makeFixtureBot, makeFixtureBotsSlice } from "../sidebar/bots-fixture-data.ts";
import { openPlace } from "./open-place.ts";
import { selectionOf } from "./page-selection.ts";
import { type Place, placeInFront } from "./places.ts";
import { OTHER_COMPUTERS_MS, pageOnReturn, THIS_COMPUTER_MS } from "./return-to-place.ts";

const tab = (tabId: string, route: string) => ({
  tabId,
  route,
  title: "",
  active: false,
  rightPanel: { kind: "none" } as const,
});

test("the Place in front follows the page, and a dialog belongs to the page behind it", () => {
  expect(placeInFront(undefined)).toBe("terminals");
  expect(placeInFront(page("/?bot=iris&env=mac", { presentation: { kind: "workbench" } }))).toBe(
    "terminals",
  );
  expect(placeInFront(page("/?bot=iris&env=mac&connectors=all"))).toBe("bots");
  expect(placeInFront(page("/?workspaces=pay&task=PAY-1"))).toBe("workspaces");
  expect(placeInFront(page("/?explainers=list"))).toBe("workspaces");
  // While the app opens where it was left, that Place is in front already.
  expect(placeInFront(page("", { opening: "bots" }))).toBe("bots");
  // My computers.
  expect(placeInFront(page("/"))).toBe("terminals");
  const newBot = "/?bot=new&env=mac";
  expect(placeInFront(page(newBot, { dialog: true, behindRoute: "" }))).toBe("terminals");
  expect(placeInFront(page(newBot, { dialog: true, behindRoute: "/?workspaces=pay" }))).toBe(
    "workspaces",
  );
});

test("a page selects its row, also when only the thing on it is named", () => {
  const all = [{ workspaceId: "pay" }, { workspaceId: "crit" }];
  const of = (route: string) => selectionOf(route, all);
  expect(of("/?bot=iris&env=mac&decision=q1")).toEqual({
    kind: "bot",
    environmentId: "mac",
    botId: "iris",
  });
  expect(of("/?bot=first&env=mac")).toEqual({ kind: "firstBot", environmentId: "mac" });
  expect(of("/?workspaces=open")).toEqual({ kind: "workspace", workspaceId: "pay", page: "Tasks" });
  const pages = {
    "/?workspaces=crit": "Tasks",
    "/?workspaces=crit&task=C-1": "Tasks",
    "/?workspaces=crit&project=auth-01": "Projects",
    "/?workspaces=crit&document=d1": "Documents",
    "/?workspaces=crit&sharedExplainer=e1": "Explainers",
  };
  for (const [route, name] of Object.entries(pages)) {
    expect(of(route)).toEqual({ kind: "workspace", workspaceId: "crit", page: name });
  }
  expect(of("/?explainers=e1")).toEqual({ kind: "explainers" });
  expect(of("")).toEqual({ kind: "none" });
});

/** What the icon of a Place does. */
function press(
  place: Place,
  bots: SidebarBotsSliceVm,
  surface: WebSurfaceSnapshot = page("", { presentation: { kind: "workbench" } }),
  waiting: WaitingSliceVm = makeFixtureWaiting(),
): string {
  let did = "";
  openPlace(
    place,
    { surface, bots, waiting },
    {
      openPage: (tabId, route) => (did += `open ${tabId} ${route}`),
      selectPage: (tabId) => (did += `select ${tabId}`),
      showTerminals: () => (did += "terminals"),
    },
  );
  return did;
}

const iris = makeFixtureBot({ botId: "iris", environmentId: "mac", name: "Iris" });
const nova = makeFixtureBot({ botId: "nova", environmentId: "mini", name: "Nova" });
const bots = { ...makeFixtureBotsSlice("empty"), bots: [iris, nova] };

test("an icon leads to the page its Place was left on, in the tab that still shows it", () => {
  const left = { bots: "/?bot=nova&env=mini", workspaces: "/?workspaces=pay&tab=documents" };
  const surface = page("", { presentation: { kind: "workbench" }, placePages: left });
  expect(press("terminals", bots, surface)).toBe("terminals");
  expect(press("bots", bots, surface)).toBe("open bot:nova /?bot=nova&env=mini");
  expect(press("workspaces", bots, surface)).toBe("open workspaces /?workspaces=pay&tab=documents");
  const openTabs = [
    // The tab of New Bot stays when the Bot is made, and shows its page.
    tab("bot:new", "/?bot=nova&env=mini&connectors=all"),
    tab("workspaces", "/?workspaces=pay&tab=documents"),
  ];
  expect(press("bots", bots, { ...surface, openTabs })).toBe("select bot:new");
  expect(press("workspaces", bots, { ...surface, openTabs })).toBe("select workspaces");
});

test("an icon leads to the first thing of a Place that was never open", () => {
  expect(press("bots", bots)).toBe("open bot:iris /?bot=iris&env=mac");
  expect(press("bots", { ...bots, bots: [{ ...iris, hidden: true }, nova] })).toBe(
    "open bot:nova /?bot=nova&env=mini",
  );
  expect(press("workspaces", bots)).toBe("open workspaces /?workspaces=open");
  const none = { ...bots, bots: [], newBotRoute: "/?bot=new&env=mac" };
  expect(press("bots", none)).toBe("open bot:first /?bot=first&env=mac");
});

test("a Bot that is gone is not returned to, unless the Bots are not listed yet", () => {
  const surface = page("", {
    presentation: { kind: "workbench" },
    placePages: { bots: "/?bot=gone&env=mac", workspaces: null },
  });
  expect(press("bots", bots, surface)).toBe("open bot:iris /?bot=iris&env=mac");
  expect(press("bots", { ...bots, bots: [] }, surface)).toBe("open bot:gone /?bot=gone&env=mac");
});

test("the icon of Bots leads to the Bot that has waited longest, not to the one left open", () => {
  const surface = page("", {
    presentation: { kind: "workbench" },
    placePages: { bots: "/?bot=iris&env=mac", workspaces: null },
  });
  const asks = (key: string, bot: WaitingSliceVm["things"][number]["bot"], since: number) => ({
    key,
    since,
    place: "bots" as const,
    name: "",
    agent: "",
    ...(bot && { bot }),
  });
  // The shell client says who waits longest, and the list says no other order.
  const waiting = {
    ...makeFixtureWaiting({ bots: 3 }),
    things: [
      asks("own", null, 50),
      asks("gone", { environmentId: "mac", botId: "gone" }, 60),
      asks("nova", { environmentId: "mini", botId: "nova" }, 100),
      asks("iris", { environmentId: "mac", botId: "iris" }, 100),
    ],
  };
  expect(press("bots", bots, surface, waiting)).toBe("open bot:nova /?bot=nova&env=mini");
});

/** Where the app opens after `waited` milliseconds. */
function onReturn(
  left: WebSurfaceSnapshot["placePages"],
  slice: SidebarBotsSliceVm,
  waited = 0,
  opening: "bots" | "workspaces" = "bots",
): string | undefined {
  return pageOnReturn(page("", { opening, placePages: left }), slice, undefined, waited)?.route;
}

const here = { ...bots, newBotRoute: "/?bot=new&env=mac" };
const nobody = { ...here, bots: [] };

test("the app opens on the page it was left on", () => {
  const left = { bots: "/?bot=iris&env=mac", workspaces: "/?workspaces=pay&task=PAY-1" };
  expect(onReturn(left, here)).toBe("/?bot=iris&env=mac&restored=1");
  expect(onReturn(left, here, 0, "workspaces")).toBe("/?workspaces=pay&task=PAY-1&restored=1");
});

test("the first use, and a Bot that is gone, open the Bots there are", () => {
  expect(onReturn({ bots: null, workspaces: null }, here)).toBe("/?bot=iris&env=mac");
  expect(onReturn({ bots: "/?bot=gone&env=mac", workspaces: null }, here)).toBe(
    "/?bot=iris&env=mac",
  );
});

test("a Bot of another computer opens once it is listed, and is not asked for before", () => {
  const left = { bots: "/?bot=nova&env=mini", workspaces: null };
  const onlyHere = { ...here, bots: [iris] };
  expect(onReturn(left, onlyHere)).toBe(undefined);
  expect(onReturn(left, here)).toBe("/?bot=nova&env=mini&restored=1");
  expect(onReturn(left, onlyHere, OTHER_COMPUTERS_MS)).toBe("/?bot=iris&env=mac");
  // Not even when nothing at all is listed.
  expect(onReturn(left, nobody, THIS_COMPUTER_MS)).toBe("/?bot=first&env=mac");
});

test("the app waits for the Bots of this computer, but not for ever", () => {
  const left = { bots: "/?bot=iris&env=mac", workspaces: null };
  expect(onReturn(left, nobody, OTHER_COMPUTERS_MS)).toBe(undefined);
  // Its own page says what is wrong with this computer.
  expect(onReturn(left, nobody, THIS_COMPUTER_MS)).toBe("/?bot=iris&env=mac");
});
