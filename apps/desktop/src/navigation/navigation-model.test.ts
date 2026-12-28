import { expect, test } from "nsh/test";
import type { SidebarBotsSliceVm, WebSurfaceSnapshot } from "sigo-native";

import { makeFixturePageSurface as page } from "../shell/fixture-snapshots.ts";
import { makeFixtureBot, makeFixtureBotsSlice } from "../sidebar/bots-fixture-data.ts";
import { openPlace } from "./open-place.ts";
import { selectionOf } from "./page-selection.ts";
import { type Place, placeInFront } from "./places.ts";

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
): string {
  let did = "";
  openPlace(
    place,
    { surface, bots },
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
