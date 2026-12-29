import { FIRST_BOT, RESTORED, WORKSPACE_CONTENT } from "@sigo/commands/page-routes";
import { readVectors } from "@sigo/golden-vectors/io";
import { beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { pageInFront, placeOf } from "./page-in-front.ts";
import {
  clearPlacePages,
  forgetPlacePagesOf,
  placePageOf,
  readPlacePages,
  recordPlacePage,
} from "./place-pages.ts";

const COMPUTER = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OTHER = "1b9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const ada = { origin: "https://api.example.com", accountId: "ada" };
const bob = { origin: "https://api.example.com", accountId: "bob" };

beforeEach(() => localStorage.clear());

const at = (
  params: Parameters<typeof pageInFront>[0]["params"],
  search: Parameters<typeof pageInFront>[0]["search"] = {},
  list?: "bots" | "computers",
) => pageInFront({ params, search, list });

const pages = z
  .object({
    firstBot: z.string(),
    restored: z.string(),
    workspaceContent: z.array(z.string()),
    routes: z.array(
      z.object({ route: z.string(), place: z.string(), kept: z.string().nullable() }),
    ),
  })
  .parse(readVectors("navigation/pages.json"));

describe("the pages that Desktop shares", () => {
  test("have the same words", () => {
    expect({ FIRST_BOT, RESTORED, WORKSPACE_CONTENT }).toEqual({
      FIRST_BOT: pages.firstBot,
      RESTORED: pages.restored,
      WORKSPACE_CONTENT: pages.workspaceContent,
    });
  });

  const ofWorkspaces = pages.routes.filter(
    ({ route, kept }) => route.startsWith("/?workspaces=") && kept !== null,
  );
  test.each(ofWorkspaces)("$route keeps what was open", ({ route, kept }) => {
    const search = Object.fromEntries(new URLSearchParams(route.slice(2)));
    const { workspaces, ...content } = Object.fromEntries(new URLSearchParams(kept?.slice(2)));
    expect(placePageOf({}, search)).toEqual({
      kind: "workspace",
      workspaceId: workspaces,
      ...content,
    });
  });
});

describe("the Place of a page", () => {
  test.each([
    ["the first page", at({}), "bots"],
    ["a Bot", at({ environmentId: COMPUTER, botId: "bot_1" }), "bots"],
    ["the first Bot", at({ environmentId: COMPUTER }, {}, "bots"), "bots"],
    ["a computer", at({ environmentId: COMPUTER }), "terminals"],
    ["a Space", at({ environmentId: COMPUTER }, { core: "c1", space: "s1" }), "terminals"],
    ["a terminal", at({ environmentId: COMPUTER, coreId: "c1", terminalId: "t1" }), "terminals"],
    ["the computers", at({}, {}, "computers"), "terminals"],
    ["a Workspace", at({}, { workspaces: "ws_1" }), "workspaces"],
    ["my Explainers", at({}, { explainers: "list" }), "workspaces"],
    [
      "a Workspace over a Bot",
      at({ environmentId: COMPUTER, botId: "bot_1" }, { workspaces: "ws_1" }),
      "workspaces",
    ],
  ] as const)("%s", (_name, page, place) => expect(placeOf(page)).toBe(place));
});

describe("the page that a Place was left on", () => {
  const bot = { kind: "bot", environmentId: COMPUTER, botId: "bot_1" } as const;
  const space = { kind: "computer", environmentId: OTHER, core: "c1", space: "s1" } as const;
  const task = { kind: "workspace", workspaceId: "ws_1", task: "PAY-4" } as const;

  test("is kept for each Place, account and Service on its own", () => {
    recordPlacePage(ada, bot);
    recordPlacePage(ada, space);
    recordPlacePage(ada, task);
    recordPlacePage(ada, { ...bot, botId: "bot_2" });
    expect(readPlacePages(ada)).toEqual({
      bots: { ...bot, botId: "bot_2" },
      terminals: space,
      workspaces: task,
    });
    expect(readPlacePages(bob)).toEqual({});
    expect(readPlacePages({ ...ada, origin: "https://other.example.com" })).toEqual({});
  });

  test("a Workspace keeps the page and the thing that was open in it", () => {
    expect(placePageOf({}, { workspaces: "ws_1", tab: "documents" })).toEqual({
      kind: "workspace",
      workspaceId: "ws_1",
      tab: "documents",
    });
    expect(placePageOf({}, { workspaces: "ws_1", task: "PAY-4" })).toEqual(task);
    // Settings lie over the page and are not where the person was.
    expect(placePageOf({}, { workspaces: "ws_1", workspaceSettings: "members" })).toEqual({
      kind: "workspace",
      workspaceId: "ws_1",
    });
    expect(placePageOf({}, {})).toBeUndefined();
  });

  test("losing access to a computer forgets only what was open there", () => {
    recordPlacePage(ada, bot);
    recordPlacePage(ada, space);
    forgetPlacePagesOf(ada.origin, COMPUTER);
    expect(readPlacePages(ada)).toEqual({ terminals: space });
  });

  test("signing out clears every account of the Service", () => {
    recordPlacePage(ada, bot);
    recordPlacePage(bob, task);
    clearPlacePages(ada.origin);
    expect(readPlacePages(ada)).toEqual({});
    expect(readPlacePages(bob)).toEqual({});
  });

  test("a stored page of another shape is left out, and the others stay", () => {
    recordPlacePage(ada, bot);
    const key = localStorage.key(0)!;
    localStorage.setItem(
      key,
      JSON.stringify({ bots: { kind: "elsewhere" }, terminals: space, workspaces: bot }),
    );
    expect(readPlacePages(ada)).toEqual({ terminals: space });
    localStorage.setItem(key, "{");
    expect(readPlacePages(ada)).toEqual({});
  });
});
