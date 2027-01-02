import { describe, expect, test } from "vitest";

import {
  closeWebTabPool,
  createInitialWebTabPool,
  desktopPageAt,
  MAX_MOUNTED_WEB_TABS,
  navigateWebTabPool,
} from "./desktop-web-tab-pool-state.ts";

describe("desktop-web-tab-pool-state", () => {
  test("keeps the current destination when an older native activation arrives late", () => {
    const current = navigateWebTabPool(createInitialWebTabPool("/"), {
      requestId: "12",
      tabId: "workspace",
      route: "/payments/documents",
      activate: true,
      peek: false,
    });
    expect(
      navigateWebTabPool(current, {
        requestId: "11",
        tabId: "workspace",
        route: "/payments/tasks",
        activate: true,
        peek: false,
      }),
    ).toBe(current);
  });

  test("preserves open tabs across switches and evicts LRU tab when exceeding bound", () => {
    let pool = createInitialWebTabPool("/");
    pool = navigateWebTabPool(
      pool,
      { tabId: "tab-1", route: "/payments/tasks", activate: true, peek: false },
      3,
    );
    expect(pool.tabs.map((t) => t.tabId)).toEqual(["tab-1"]);
    expect(pool.activeTabId).toBe("tab-1");

    pool = navigateWebTabPool(
      pool,
      { tabId: "tab-2", route: "/explainers", activate: true, peek: false },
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
      { tabId: "tab-1", route: "/payments/tasks", activate: true, peek: false },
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
    let pool = createInitialWebTabPool("/payments/tasks");
    pool = navigateWebTabPool(pool, {
      tabId: "tab-a",
      route: "/payments/tasks",
      activate: true,
      peek: false,
    });
    pool = navigateWebTabPool(pool, {
      tabId: "tab-b",
      route: "/explainers/exp-1",
      activate: true,
      peek: true,
    });
    pool = closeWebTabPool(pool, "tab-b");
    expect(pool.tabs.map((t) => t.tabId)).toEqual(["primary", "tab-a"]);
    expect(pool.activeTabId).toBe("tab-a");
  });

  test("a tab shows the pages of the shared addresses, with an ID as the text that it is", () => {
    for (const [route, page] of [
      ["/", { kind: "home" }],
      ["/workspaces", { kind: "workspaces" }],
      ["/payments/projects/auth-1", { kind: "project", address: "payments", project: "auth-1" }],
      ["/explainers/exp-42", { kind: "explainer", explainerId: "exp-42" }],
      [
        "/computers/e/bots/b?conversation=123",
        { kind: "bot", environmentId: "e", botId: "b", conversation: "123" },
      ],
      ["/computers/e/bots/new", { kind: "newBot", environmentId: "e" }],
      [
        "/computers/e/bots/b/tasks/t",
        { kind: "localTask", environmentId: "e", botId: "b", taskId: "t" },
      ],
      [
        "/computers/e/connectors/conn.1",
        { kind: "connector", environmentId: "e", connectionId: "conn.1" },
      ],
    ] as const) {
      expect(desktopPageAt(route)).toEqual(page);
    }
  });

  test("a native place and an address of an older version are no page of a tab", () => {
    for (const route of [
      "/computers/e",
      "/computers/e/spaces/core/s",
      "/computers/e/terminals/core/t",
      "/?bot=b&env=e",
      "/?workspaces=ws-1&task=PAY-1",
      "/?explainers=list",
    ]) {
      expect(desktopPageAt(route)).toBeUndefined();
    }
  });
});
