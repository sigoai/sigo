import { describe, expect, it } from "vitest";

import { itemRefKey } from "./item-ref.ts";
import { authorizeOwners, ownerKey } from "./owner.ts";
import type { PaletteItem } from "./palette-item.ts";
import { emptyPaletteMemory, recordVisit } from "./palette-memory.ts";
import { itemKindLabel, rankPaletteItems } from "./palette-results.ts";

const NOW = Date.UTC(2026, 11, 13);
const everyone = authorizeOwners({
  environmentIds: ["env-a", "env-b"],
  workspaceIds: ["ws-1"],
});

function space(spaceId: string, title: string, extra: Partial<PaletteItem> = {}): PaletteItem {
  return {
    ref: { kind: "space", environmentId: "env-a", coreId: "core", spaceId },
    title,
    searchTerms: [],
    primaryCommand: "open-space",
    enterable: true,
    ...extra,
  };
}

function terminal(address: string, title: string, extra: Partial<PaletteItem> = {}): PaletteItem {
  return {
    ref: { kind: "terminal", environmentId: "env-b", coreId: "core", address },
    title,
    searchTerms: [],
    primaryCommand: "open-terminal",
    enterable: false,
    ...extra,
  };
}

function task(taskId: string, identifier: string, title: string): PaletteItem {
  return {
    ref: { kind: "task", workspaceId: "ws-1", taskId },
    title: `${identifier} ${title}`,
    searchTerms: [],
    primaryCommand: "open-task",
    enterable: false,
  };
}

function command(commandId: string, title: string): PaletteItem {
  return {
    ref: { kind: "command", commandId },
    title,
    searchTerms: [],
    primaryCommand: commandId,
    enterable: false,
  };
}

const titles = (ranked: readonly { readonly item: PaletteItem }[]) =>
  ranked.map((entry) => entry.item.title);

describe("rankPaletteItems", () => {
  it("ranks every kind in one list by match tier", () => {
    const ranked = rankPaletteItems(
      [
        command("sign-out", "Sign out"),
        terminal("t1", "deploy sigo"),
        space("s1", "sigo"),
        task("task-1", "SIGO-723", "Project lifecycle"),
        space("s2", "sigo-mobile"),
      ],
      { query: "sigo", now: NOW, isOwnerAuthorized: everyone },
    );
    const order = titles(ranked);
    expect(order[0]).toBe("sigo");
    expect(order.slice(1, 3).toSorted()).toEqual(["SIGO-723 Project lifecycle", "sigo-mobile"]);
    expect(order.slice(3).toSorted()).toEqual(["Sign out", "deploy sigo"]);
    expect(ranked.map(({ kind }) => kind).toSorted()).toEqual([
      "Command",
      "Space",
      "Space",
      "Task",
      "Terminal",
    ]);
  });

  it("finds sigo-web from the word initials sw and reports the highlighted positions", () => {
    const [first] = rankPaletteItems([space("s1", "sigo-web"), space("s2", "acme")], {
      query: "sw",
      now: NOW,
      isOwnerAuthorized: everyone,
    });
    expect(first?.item.title).toBe("sigo-web");
    expect(first?.highlight).toEqual([0, 5]);
  });

  it("matches CJK titles by substring only", () => {
    const ranked = rankPaletteItems(
      [terminal("t1", "部署前端服务"), terminal("t2", "部门前台"), terminal("t3", "前端")],
      { query: "前端", now: NOW, isOwnerAuthorized: everyone },
    );
    expect(titles(ranked)).toEqual(["前端", "部署前端服务"]);
  });

  it("finds Spaces and Documents that hold every word of a query with CJK text", () => {
    const guide: PaletteItem = {
      ref: { kind: "document", workspaceId: "ws-1", documentId: "d-1" },
      title: "Telegram 机器人：发送图片",
      searchTerms: [],
      primaryCommand: "open-document",
      enterable: false,
    };
    const ranked = rankPaletteItems(
      [guide, space("s1", "telegram-图片"), space("s2", "telegram"), space("s3", "图片")],
      { query: "图片 telegram", now: NOW, isOwnerAuthorized: everyone },
    );
    expect(titles(ranked).toSorted()).toEqual(["Telegram 机器人：发送图片", "telegram-图片"]);
  });

  it("lists a Task found by a label below those found by title, and says which label", () => {
    const labeled = (id: string, title: string, ...names: string[]): PaletteItem => ({
      ...task(id, "PAY-1", title),
      wordMatch: { labels: names.map((name) => ({ name, color: "label-blue" })) },
    });
    const memory = recordVisit(
      emptyPaletteMemory("acct"),
      {
        itemId: itemRefKey({ kind: "task", workspaceId: "ws-1", taskId: "label" }),
        owner: ownerKey({ kind: "workspace", workspaceId: "ws-1" }),
      },
      NOW,
    );
    const ranked = rankPaletteItems(
      [
        labeled("label", "Refund flow", "Bug", "Checkout"),
        labeled("inside", "Precheckout page", "Checkout"),
        labeled("other", "Refund flow", "Bug"),
      ],
      { query: "checkout", now: NOW, isOwnerAuthorized: everyone, memory },
    );
    expect(ranked.map(({ item, matchedLabels }) => [item.title, matchedLabels])).toEqual([
      ["PAY-1 Precheckout page", undefined],
      [
        "PAY-1 Refund flow",
        [{ name: "Checkout", color: "label-blue", positions: [0, 1, 2, 3, 4, 5, 6, 7] }],
      ],
    ]);
  });

  it("lifts Needs you and Error items a little within the same tier", () => {
    const ranked = rankPaletteItems(
      [
        terminal("a", "api idle"),
        terminal("b", "api blocked", { accessories: { agentState: "Needs you" } }),
        terminal("c", "api failed", { accessories: { agentState: "Error" } }),
        terminal("d", "api"),
      ],
      { query: "api", now: NOW, isOwnerAuthorized: everyone },
    );
    expect(titles(ranked)).toEqual(["api", "api blocked", "api failed", "api idle"]);
  });

  it("drops items whose Environment or Workspace is no longer authorized", () => {
    const ranked = rankPaletteItems(
      [space("s1", "sigo"), terminal("t1", "sigo shell"), task("task-1", "SIGO-1", "sigo task")],
      {
        query: "sigo",
        now: NOW,
        isOwnerAuthorized: authorizeOwners({ environmentIds: ["env-a"], workspaceIds: [] }),
      },
    );
    expect(titles(ranked)).toEqual(["sigo"]);
  });

  it("gives a small boost to the sidebar-filtered computer without hiding other computers", () => {
    const ranked = rankPaletteItems([space("s1", "sigo web"), terminal("t1", "sigo shell")], {
      query: "sigo",
      now: NOW,
      isOwnerAuthorized: everyone,
      boostEnvironmentId: "env-b",
    });
    expect(titles(ranked)).toEqual(["sigo shell", "sigo web"]);
  });

  it("does not highlight a row that matched only a search term", () => {
    const [first] = rankPaletteItems([space("s1", "berth", { searchTerms: ["MacBook Pro"] })], {
      query: "macbook",
      now: NOW,
      isOwnerAuthorized: everyone,
    });
    expect(first?.item.title).toBe("berth");
    expect(first?.highlight).toEqual([]);
  });

  it("ranks fallbackMatch full-text hits below title matches and preserves score order", () => {
    const docBodyHigh: PaletteItem = {
      ref: { kind: "document", workspaceId: "ws-1", documentId: "doc-high" },
      title: "Architecture",
      subtitle: "Payments · high relevance body snippet",
      searchTerms: [],
      fallbackMatch: { tier: "fuzzy", score: 12.5 },
      primaryCommand: "open-document",
      enterable: false,
    };
    const docBodyLow: PaletteItem = {
      ref: { kind: "document", workspaceId: "ws-1", documentId: "doc-low" },
      title: "Notes",
      subtitle: "Payments · low relevance body snippet",
      searchTerms: [],
      fallbackMatch: { tier: "fuzzy", score: 2.1 },
      primaryCommand: "open-document",
      enterable: false,
    };
    const docTitlePrefix: PaletteItem = {
      ref: { kind: "document", workspaceId: "ws-1", documentId: "doc-title" },
      title: "中文词语指南",
      subtitle: "Payments",
      searchTerms: [],
      fallbackMatch: { tier: "word-initial", score: 4.0 },
      primaryCommand: "open-document",
      enterable: false,
    };
    const ranked = rankPaletteItems([docBodyLow, docBodyHigh, docTitlePrefix], {
      query: "中文词语",
      now: NOW,
      isOwnerAuthorized: everyone,
    });
    expect(titles(ranked)).toEqual(["中文词语指南", "Architecture", "Notes"]);
    expect(ranked[0]?.highlight).toEqual([0, 1, 2, 3]);
    expect(ranked[1]?.highlight).toEqual([]);
    expect(ranked[2]?.highlight).toEqual([]);
  });
});

describe("rankPaletteItems source limit", () => {
  it("keeps at most 50 rows per kind, the best ranked ones, so no list needs virtualization", () => {
    const spaces = Array.from({ length: 120 }, (_, index) =>
      space(`s${String(index).padStart(3, "0")}`, `api ${String(index).padStart(3, "0")}`),
    );
    const ranked = rankPaletteItems([...spaces, terminal("t1", "api")], {
      query: "api",
      now: NOW,
      isOwnerAuthorized: everyone,
    });
    expect(ranked.filter(({ item }) => item.ref.kind === "space")).toHaveLength(50);
    expect(ranked[0]?.item.title).toBe("api");
    expect(ranked[1]?.item.title).toBe("api 000");
    expect(ranked.at(-1)?.item.title).toBe("api 049");
  });
});

describe("itemKindLabel", () => {
  it("names each kind the way rows show it", () => {
    expect(itemKindLabel("space")).toBe("Space");
    expect(itemKindLabel("terminal")).toBe("Terminal");
    expect(itemKindLabel("bot")).toBe("Bot");
    expect(itemKindLabel("task")).toBe("Task");
    expect(itemKindLabel("command")).toBe("Command");
  });
});

describe("authorizeOwners", () => {
  it("allows current Environments, current Workspace memberships, and the account", () => {
    const allowed = authorizeOwners({ environmentIds: ["env-a"], workspaceIds: ["ws-1"] });
    expect(allowed("environment:env-a")).toBe(true);
    expect(allowed("environment:env-z")).toBe(false);
    expect(allowed("workspace:ws-1")).toBe(true);
    expect(allowed("workspace:ws-2")).toBe(false);
    expect(allowed("account")).toBe(true);
  });
});
