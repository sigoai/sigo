import { expect, test } from "nsh/test";
import type { LayoutShellSnapshot, WebSurfaceSnapshot } from "sigo-native";
import { z } from "zod";

import {
  makeFixtureLayoutSnapshot,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
} from "../shell/fixture-snapshots.ts";
import {
  DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
  resolveDesktopBindings,
} from "../shortcuts/index.ts";
import { itemRefForPaletteRow, itemRefForRoute, rowIdsForItemKeys } from "./palette-item-ref.ts";
import {
  buildPaletteQueryRequestJson,
  itemRefKey,
  loadPaletteFavorites,
  loadPaletteMemory,
  serializePaletteMemory,
} from "./palette-model.ts";
import { itemsInFront, NOTHING_IN_FRONT, recordVisits, rowIdsInFront } from "./palette-visits.ts";

// What a released app wrote: the choice of a Space, a terminal and a Command in the palette.
const STORED = JSON.stringify({
  version: 1,
  accountId: "local",
  visits: [
    {
      itemId: '["space","env-1","core-1","sp-old"]',
      owner: "environment:env-1",
      score: 1.5,
      visitedAt: 300,
    },
    { itemId: '["command","home"]', owner: "account", score: 1, visitedAt: 200 },
    {
      itemId: '["terminal","env-1","core-1","t-old"]',
      owner: "environment:env-1",
      score: 1,
      visitedAt: 100,
    },
  ],
  choices: [],
});

const web = (over: Partial<WebSurfaceSnapshot>): WebSurfaceSnapshot => ({
  ...makeFixtureWebSurface("dark"),
  presentation: { kind: "workbench" },
  ...over,
});

function front(options: {
  space?: string;
  terminal?: string;
  page?: string;
  home?: boolean;
  settings?: string;
  peek?: string;
  computer?: string;
}) {
  const base = makeFixtureLayoutSnapshot("dark", false, true);
  const layout: LayoutShellSnapshot = {
    ...base,
    environmentId: options.computer ?? "env-1",
    coreId: "core-1",
    panes: base.panes.map((pane) => ({ ...pane, terminalId: options.terminal ?? "t1" })),
    peek: { ...base.peek, open: Boolean(options.peek), terminalId: options.peek ?? "" },
  };
  return itemsInFront({
    layout,
    spaces: {
      ...makeFixtureSidebarSpaces(),
      activeEnvironmentId: "env-1",
      activeCoreId: "core-1",
      activeSpaceId: options.space ?? "sp-1",
    },
    webSurface: options.page
      ? web({ presentation: { kind: "page" }, activeRoute: options.page })
      : web({ presentation: { kind: options.home ? "home" : "workbench" } }),
    settings: {
      settingsOpen: options.settings !== undefined,
      settingsSection: options.settings ?? "",
    },
    signedIn: true,
  });
}

/** Goes through `places` in order and gives the stored memory after the last. */
function walk(places: readonly Parameters<typeof front>[0][], stored = "") {
  let memory = stored;
  let before = NOTHING_IN_FRONT;
  places.forEach((place, index) => {
    const now = front(place);
    const next = recordVisits(memory, before, now, 1_000 + index);
    if (next) memory = serializePaletteMemory(next);
    before = now;
  });
  return memory;
}

function recentIds(memoryJson: string, webResults: Parameters<typeof rowIdsForItemKeys>[1] = []) {
  const request = z.object({ recentIds: z.array(z.string()) }).parse(
    JSON.parse(
      buildPaletteQueryRequestJson({
        query: "",
        stack: [],
        actionsOpen: false,
        quickSwitchPhase: "idle",
        selectedId: "",
        layout: undefined,
        effective: resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES),
        memory: loadPaletteMemory(memoryJson),
        favorites: loadPaletteFavorites(""),
        webResults,
        currentIds: [],
        signedIn: true,
        sidebarCollapsed: false,
        explainerReady: false,
      }),
    ),
  );
  return request.recentIds;
}

test("each place someone goes to is in Recent, the last one first", () => {
  const memory = walk([
    { space: "sp-1", terminal: "t1" },
    { space: "sp-2", terminal: "t2" },
    { space: "sp-2", terminal: "t3" },
    { page: "/?bot=iris&env=env-1" },
    { page: "/?workspaces=ws-1" },
  ]);
  expect(recentIds(memory)).toEqual([
    "workspace:ws-1",
    "bot:iris",
    "terminal:env-1:core-1:t3",
    "space:env-1:core-1:sp-2",
    "terminal:env-1:core-1:t2",
    "space:env-1:core-1:sp-1",
    "terminal:env-1:core-1:t1",
  ]);
});

test("going somewhere again moves its row and never adds a second one", () => {
  const memory = walk([
    { space: "sp-1", terminal: "t1" },
    { space: "sp-2", terminal: "t2" },
    { space: "sp-1", terminal: "t1" },
    { space: "sp-1", terminal: "t1" },
  ]);
  expect(recentIds(memory)).toEqual([
    "space:env-1:core-1:sp-1",
    "terminal:env-1:core-1:t1",
    "space:env-1:core-1:sp-2",
    "terminal:env-1:core-1:t2",
  ]);
  expect(loadPaletteMemory(memory).visits.length).toBe(4);
});

test("a palette row and the place it opens have one key", () => {
  const now = front({ space: "sp-2", terminal: "t2" });
  const row = { targetRoute: "", environmentId: "env-1", coreId: "core-1", inboxTarget: null };
  expect(now.place).toEqual(itemRefForPaletteRow({ ...row, itemKind: "space", targetId: "sp-2" }));
  expect(now.terminal).toEqual(
    itemRefForPaletteRow({ ...row, itemKind: "terminal", targetId: "t2" }),
  );
  const route = "/?bot=iris&env=env-1";
  expect(front({ page: route }).place).toEqual(
    itemRefForPaletteRow({ ...row, itemKind: "bot", targetId: "iris", targetRoute: route }),
  );
});

test("Settings and Peek count on their own and do not visit what is behind them again", () => {
  const memory = walk([
    { space: "sp-1", terminal: "t1" },
    { space: "sp-1", terminal: "t1", settings: "devices" },
    { space: "sp-1", terminal: "t1" },
  ]);
  expect(recentIds(memory)[0]).toBe("settings-page:devices");
  expect(front({ peek: "t9" }).terminal).toMatchObject({ address: "t9" });
  expect(front({ home: true })).toEqual({ terminal: null, place: null, settings: null });
});

test("a terminal is recorded on the computer that runs it", () => {
  // The layout says where its terminal runs; the list of Spaces may still name the last computer.
  expect(front({ peek: "t7", computer: "env-2" }).terminal).toMatchObject({
    environmentId: "env-2",
    address: "t7",
  });
});

test("the rows in front are the terminal, its Space and an open Settings page", () => {
  expect(rowIdsInFront(front({ space: "sp-1", terminal: "t1", settings: "devices" }), [])).toEqual([
    "terminal:env-1:core-1:t1",
    "space:env-1:core-1:sp-1",
    "settings-page:devices",
  ]);
  expect(rowIdsInFront(front({ page: "/?workspaces=ws-1" }), [])).toEqual(["workspace:ws-1"]);
  expect(rowIdsInFront(front({ home: true }), [])).toEqual([]);
});

test("a restart in the same place adds no visit", () => {
  const memory = walk([{ space: "sp-1", terminal: "" }]);
  expect(recordVisits(memory, NOTHING_IN_FRONT, front({ space: "sp-1", terminal: "" }), 9)).toBe(
    null,
  );
});

test("the memory of a released app is read as it is and keeps every visit", () => {
  expect(JSON.parse(serializePaletteMemory(loadPaletteMemory(STORED)))).toEqual(JSON.parse(STORED));
  expect(recentIds(STORED)).toEqual([
    "space:env-1:core-1:sp-old",
    "command:home",
    "terminal:env-1:core-1:t-old",
  ]);
  const next = walk([{ space: "sp-new", terminal: "t-new" }], STORED);
  expect(loadPaletteMemory(next).visits.map(({ itemId }) => itemId)).toEqual([
    '["space","env-1","core-1","sp-new"]',
    '["terminal","env-1","core-1","t-new"]',
    '["space","env-1","core-1","sp-old"]',
    '["command","home"]',
    '["terminal","env-1","core-1","t-old"]',
  ]);
});

test("a page is found by its link, also after a rename", () => {
  const visited = itemRefForRoute("/?workspaces=ws-1&project=old-name-0123456789ab");
  const page = {
    kind: "project",
    id: "11111111-2222-4333-8444-555555555555",
    title: "New name",
    subtitle: "",
    route: "/?workspaces=ws-1&project=new-name-0123456789ab",
    workspaceId: "ws-1",
    workspaceName: "",
    unread: false,
  };
  expect(rowIdsForItemKeys([visited ? itemRefKey(visited) : ""], [page])).toEqual([
    `project:${page.id}`,
  ]);
  for (const route of [
    "/",
    "/?bot=new&env=env-1",
    "/?explainers=list",
    "/?workspaces=open",
    "/?workspaces=ws-1&design=d-1",
  ]) {
    expect(itemRefForRoute(route)).toBe(null);
  }
  expect(rowIdsForItemKeys(["not a key", "[]"], [])).toEqual([]);
});

test("Spaces with one id on two cores are two rows", () => {
  const keys = ["core-1", "core-2"].map((core) => JSON.stringify(["space", "env-1", core, "main"]));
  expect(rowIdsForItemKeys(keys, [])).toEqual([
    "space:env-1:core-1:main",
    "space:env-1:core-2:main",
  ]);
});
