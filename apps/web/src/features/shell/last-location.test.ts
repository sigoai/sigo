import { beforeEach, describe, expect, test } from "vitest";

import {
  clearLastLocation,
  forgetLastComputer,
  lastLocationOf,
  readLastLocation,
  readLastWorkspace,
  recordLastLocation,
} from "./last-location.ts";

const COMPUTER = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const ada = { origin: "https://api.example.com", accountId: "ada" };
const bob = { origin: "https://api.example.com", accountId: "bob" };

beforeEach(() => localStorage.clear());

describe("last location", () => {
  test("is kept for each Service and account on its own", () => {
    recordLastLocation(ada, { kind: "computer", environmentId: COMPUTER, core: "c1", space: "s1" });
    recordLastLocation(
      { ...ada, origin: "https://other.example.com" },
      { kind: "explainer", explainerId: "list" },
    );
    expect(readLastLocation(ada)).toEqual({
      kind: "computer",
      environmentId: COMPUTER,
      core: "c1",
      space: "s1",
    });
    expect(readLastLocation(bob)).toBeUndefined();
  });

  test("migrates a v1 Space and remembers the last Workspace across computer visits", () => {
    const previous = "sigo:last-location:v1:https%3A%2F%2Fapi.example.com:ada";
    const space = {
      kind: "computer",
      environmentId: COMPUTER,
      core: "c1",
      space: "s1",
      layoutTab: "t1",
    } as const;
    localStorage.setItem(previous, JSON.stringify(space));
    expect(readLastLocation(ada)).toEqual(space);
    recordLastLocation(ada, {
      kind: "workspace",
      workspaceId: "ws_1",
      page: { kind: "task", taskId: "t1" },
    });
    expect(localStorage.getItem(previous)).toBeNull();
    recordLastLocation(ada, space);
    expect(readLastWorkspace(ada)).toBe("ws_1");
    expect(readLastWorkspace(bob)).toBeUndefined();
    clearLastLocation(ada.origin);
    expect(readLastWorkspace(ada)).toBeUndefined();
  });

  test("going home clears it", () => {
    recordLastLocation(ada, { kind: "workspace", workspaceId: "ws_1" });
    recordLastLocation(ada, undefined);
    expect(readLastLocation(ada)).toBeUndefined();
  });

  test("signing out clears every account of the Service and no other Service", () => {
    const other = { ...ada, origin: "https://other.example.com" };
    for (const account of [ada, bob, other])
      recordLastLocation(account, { kind: "workspace", workspaceId: "ws_1" });
    clearLastLocation(ada.origin);
    expect(readLastLocation(ada)).toBeUndefined();
    expect(readLastLocation(bob)).toBeUndefined();
    expect(readLastLocation(other)).toBeDefined();
  });

  test("losing access to a computer forgets only a location on that computer", () => {
    recordLastLocation(ada, { kind: "bot", environmentId: COMPUTER, botId: "bot_1" });
    recordLastLocation(bob, { kind: "workspace", workspaceId: "ws_1" });
    forgetLastComputer(ada.origin, COMPUTER);
    expect(readLastLocation(ada)).toBeUndefined();
    expect(readLastLocation(bob)).toBeDefined();
  });

  test("a stored value of another shape is ignored", () => {
    recordLastLocation(ada, { kind: "workspace", workspaceId: "ws_1" });
    const key = "sigo:last-location:v2:https%3A%2F%2Fapi.example.com:ada";
    for (const raw of ["{", '{"kind":"terminal"}', '{"kind":"elsewhere","href":"//evil.test"}']) {
      localStorage.setItem(key, raw);
      expect(readLastLocation(ada)).toBeUndefined();
    }
  });
});

describe("the location of an address", () => {
  test("the terminal, Bot or Space is remembered by id", () => {
    const params = { environmentId: COMPUTER };
    expect(lastLocationOf({ ...params, coreId: "c1", terminalId: "t7" }, {})).toEqual({
      kind: "terminal",
      environmentId: COMPUTER,
      coreId: "c1",
      terminalId: "t7",
    });
    expect(lastLocationOf({ ...params, botId: "bot_1" }, {})).toEqual({
      kind: "bot",
      environmentId: COMPUTER,
      botId: "bot_1",
    });
    const space = { ...params, coreId: "c1", spaceId: "s1" };
    const computer = { kind: "computer", environmentId: COMPUTER } as const;
    const saved = { ...computer, core: "c1", space: "s1" };
    expect(lastLocationOf(space, {})).toEqual(saved);
    expect(lastLocationOf(space, { tab: "t1" })).toEqual({ ...saved, layoutTab: "t1" });
    expect(lastLocationOf(params, { tab: "t1" })).toEqual(computer);
  });

  test("the first-use page has none", () => {
    expect(lastLocationOf({}, {})).toBeUndefined();
  });
});
