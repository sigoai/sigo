import { describe, expect, test } from "vitest";

import {
  closeWebTabPool,
  createInitialWebTabPool,
  desktopBotRoute,
  MAX_MOUNTED_WEB_TABS,
  navigateWebTabPool,
  parseDesktopWebRoute,
} from "./desktop-web-tab-pool-state.ts";

describe("desktop-web-tab-pool-state", () => {
  test("keeps the current destination when an older native activation arrives late", () => {
    const current = navigateWebTabPool(createInitialWebTabPool("/"), {
      requestId: "12",
      tabId: "workspace",
      route: "/?workspaces=ws-1&tab=documents",
      activate: true,
      peek: false,
    });
    expect(
      navigateWebTabPool(current, {
        requestId: "11",
        tabId: "workspace",
        route: "/?workspaces=ws-1",
        activate: true,
        peek: false,
      }),
    ).toBe(current);
  });

  test("a page that Desktop returned to by itself is marked, and its address stays clean", () => {
    const open = (pool: ReturnType<typeof createInitialWebTabPool>, route: string) =>
      navigateWebTabPool(pool, { tabId: "workspaces", route, activate: true, peek: false });
    const returned = open(createInitialWebTabPool("/"), "/?workspaces=ws-1&restored=1");
    expect(returned.tabs[0]).toMatchObject({ route: "/?workspaces=ws-1", restored: true });
    // The person opens it again.
    const asked = open(returned, "/?workspaces=ws-1");
    expect(asked.tabs[0]).toMatchObject({ route: "/?workspaces=ws-1" });
    expect(asked.tabs[0]?.restored).toBeUndefined();
  });

  test("preserves open tabs across switches and evicts LRU tab when exceeding bound", () => {
    let pool = createInitialWebTabPool("/");
    pool = navigateWebTabPool(
      pool,
      { tabId: "tab-1", route: "/?workspaces=ws-1", activate: true, peek: false },
      3,
    );
    expect(pool.tabs.map((t) => t.tabId)).toEqual(["tab-1"]);
    expect(pool.activeTabId).toBe("tab-1");

    pool = navigateWebTabPool(
      pool,
      { tabId: "tab-2", route: "/?explainers=list", activate: true, peek: false },
      3,
    );
    pool = navigateWebTabPool(
      pool,
      { tabId: "tab-3", route: "/?settings=appearance", activate: true, peek: false },
      3,
    );
    // Touch tab-1 so tab-2 becomes least recently used.
    pool = navigateWebTabPool(
      pool,
      { tabId: "tab-1", route: "/?workspaces=ws-1", activate: true, peek: false },
      3,
    );
    pool = navigateWebTabPool(
      pool,
      { tabId: "tab-4", route: "/?settings=tokens", activate: true, peek: false },
      3,
    );
    expect(pool.tabs.map((t) => t.tabId)).toEqual(["tab-1", "tab-3", "tab-4"]);
    expect(pool.activeTabId).toBe("tab-4");
    expect(MAX_MOUNTED_WEB_TABS).toBe(8);
  });

  test("closeWebTabPool evicts target tab and activates most recent remaining tab", () => {
    let pool = createInitialWebTabPool("/?workspaces=ws-1");
    pool = navigateWebTabPool(pool, {
      tabId: "tab-a",
      route: "/?workspaces=ws-1",
      activate: true,
      peek: false,
    });
    pool = navigateWebTabPool(pool, {
      tabId: "tab-b",
      route: "/?explainers=exp-1",
      activate: true,
      peek: true,
    });
    pool = closeWebTabPool(pool, "tab-b");
    expect(pool.tabs.map((t) => t.tabId)).toEqual(["primary", "tab-a"]);
    expect(pool.activeTabId).toBe("tab-a");
  });

  test("parseDesktopWebRoute maps workspaces and explainers routes", () => {
    expect(
      parseDesktopWebRoute("/?workspaces=ws-1&tab=projects&taskLabel=lbl-bug&project=proj-9"),
    ).toEqual({
      kind: "workspaces",
      requested: "ws-1",
      settings: undefined,
      resource: { kind: "project", id: "proj-9" },
      tab: "projects",
      sharedExplainer: undefined,
      taskLabel: "lbl-bug",
      taskStatus: undefined,
      taskView: undefined,
    });
    expect(parseDesktopWebRoute("/?explainers=exp-42&followUp=fu-1")).toEqual({
      kind: "explainers",
      requested: "exp-42",
      followUpId: "fu-1",
    });
  });

  test("parseDesktopWebRoute maps the Bot, New Bot, and Design routes native entries open", () => {
    expect(parseDesktopWebRoute("/?bot=b&env=e")).toEqual({
      kind: "bot",
      botId: "b",
      environmentId: "e",
    });
    expect(parseDesktopWebRoute("/?bot=b&env=e&connectors=add")).toEqual({
      kind: "bot",
      botId: "b",
      environmentId: "e",
      connectors: "add",
    });
    expect(parseDesktopWebRoute("/?connector=conn_1&env=e")).toEqual({
      kind: "connector",
      connectionId: "conn_1",
      environmentId: "e",
    });
    expect(parseDesktopWebRoute("/?bot=new&env=e")).toEqual({
      kind: "new-bot",
      environmentId: "e",
    });
    expect(parseDesktopWebRoute("/?bot=first&env=e")).toEqual({
      kind: "first-bot",
      environmentId: "e",
    });
    expect(parseDesktopWebRoute("/?bot=b&env=e&task=t")).toEqual({
      kind: "local-task",
      botId: "b",
      environmentId: "e",
      taskId: "t",
    });
    // The owner supervises this Task, so it has no Bot.
    expect(parseDesktopWebRoute("/?bot=&env=e&task=t")).toEqual({
      kind: "local-task",
      botId: "",
      environmentId: "e",
      taskId: "t",
    });
    expect(parseDesktopWebRoute("/?bot=b&env=e&decision=task%3Ad1")).toEqual({
      kind: "bot",
      botId: "b",
      environmentId: "e",
      decision: "task:d1",
    });
    expect(parseDesktopWebRoute("/?workspaces=new")).toEqual({ kind: "new-workspace" });
    expect(parseDesktopWebRoute("/?request=inv-1")).toEqual({
      kind: "workspace-request",
      requestId: "inv-1",
    });
    expect(parseDesktopWebRoute("/?workspaces=w&design=d")).toMatchObject({
      kind: "workspaces",
      requested: "w",
      resource: { kind: "design", id: "d" },
    });
    // `bots` is not a route: one spelling, no alias.
    expect(parseDesktopWebRoute("/?bots=b")).toEqual({ kind: "home" });
  });

  test("desktopBotRoute builds the same route as the native sidebar row", () => {
    expect(desktopBotRoute("bot-1", "env-local")).toBe("/?bot=bot-1&env=env-local");
    expect(desktopBotRoute("a&b", "c d")).toBe("/?bot=a%26b&env=c+d");
  });

  test("never routes Settings pages to Web content under host: desktop", () => {
    for (const page of ["appearance", "tokens", "account", "devices", "models"]) {
      expect(parseDesktopWebRoute(`/?settings=${page}`)).toEqual({ kind: "home" });
    }
    expect(parseDesktopWebRoute("/?settings=models&bot=b-1&env=e-1")).toEqual({
      kind: "bot",
      botId: "b-1",
      environmentId: "e-1",
    });
  });
});
