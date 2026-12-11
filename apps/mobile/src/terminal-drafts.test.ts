import { createAccessScopeCoordinator } from "@sigo/state/react";
import { describe, expect, it, vi } from "vitest";

import {
  createBotDraftStore,
  createTerminalDraftStore,
  terminalDraftTargetFromLink,
  type BotDraftTarget,
  type TerminalDraftTarget,
} from "./terminal-drafts.ts";
import { terminalLink } from "./terminal-link.ts";

function target(
  serviceOrigin: string,
  environmentId: string,
  address = "t1",
  coreId = "core-1",
): TerminalDraftTarget {
  return {
    serviceOrigin,
    environmentId,
    reference: { environmentId, coreId, address },
  };
}

describe("createTerminalDraftStore", () => {
  it("stores terminal and chat drafts independently per terminal identity and service origin", () => {
    const store = createTerminalDraftStore();
    const first = target("https://a.test", "env-1", "t1");
    const second = target("https://a.test", "env-1", "t2");
    const otherService = target("https://b.test", "env-1", "t1");

    store.set(first, "terminal", "echo first");
    store.set(first, "chat", "Explain the diff");
    store.set(second, "terminal", "echo second");
    store.set(otherService, "terminal", "echo other service");

    expect(store.get(first, "terminal")).toBe("echo first");
    expect(store.get(first, "chat")).toBe("Explain the diff");
    expect(store.get(second, "terminal")).toBe("echo second");
    expect(store.get(second, "chat")).toBe("");
    expect(store.get(otherService, "terminal")).toBe("echo other service");
    expect(store.get(otherService, "chat")).toBe("");
  });

  it("normalizes service origins and supports terminalDraftTargetFromLink", () => {
    const store = createTerminalDraftStore();
    const link = terminalLink(new URL("https://a.test/"), "env-1", {
      environmentId: "env-1",
      coreId: "core-1",
      address: "t1",
    });

    store.set(terminalDraftTargetFromLink(link), "terminal", "git status");
    expect(store.get(target("https://a.test", "env-1", "t1"), "terminal")).toBe("git status");
    expect(store.get(target("https://a.test/", "env-1", "t1"), "terminal")).toBe("git status");
  });

  it("supports functional updates and clears empty drafts", () => {
    const store = createTerminalDraftStore();
    const term = target("https://a.test", "env-1", "t1");

    store.set(term, "chat", "draft");
    store.set(term, "chat", (current) => (current ? `/tmp/a.png ${current}` : "/tmp/a.png "));
    expect(store.get(term, "chat")).toBe("/tmp/a.png draft");

    store.set(term, "chat", (current) => (current === "/tmp/a.png draft" ? "" : current));
    expect(store.get(term, "chat")).toBe("");
  });

  it("wipes only the revoked environment or the whole service without affecting peers", () => {
    const store = createTerminalDraftStore();
    const env1t1 = target("https://a.test", "env-1", "t1");
    const env1t2 = target("https://a.test", "env-1", "t2");
    const env2t1 = target("https://a.test", "env-2", "t1");
    const otherService = target("https://b.test", "env-1", "t1");

    store.set(env1t1, "terminal", "secret-1");
    store.set(env1t1, "chat", "chat-secret-1");
    store.set(env1t2, "terminal", "secret-2");
    store.set(env2t1, "terminal", "keep-env-2");
    store.set(env2t1, "chat", "keep-chat-2");
    store.set(otherService, "terminal", "keep-other-service");

    store.clearScope({ kind: "environment", origin: "https://a.test", environmentId: "env-1" });
    expect(store.get(env1t1, "terminal")).toBe("");
    expect(store.get(env1t1, "chat")).toBe("");
    expect(store.get(env1t2, "terminal")).toBe("");
    expect(store.get(env2t1, "terminal")).toBe("keep-env-2");
    expect(store.get(env2t1, "chat")).toBe("keep-chat-2");
    expect(store.get(otherService, "terminal")).toBe("keep-other-service");

    store.clearScope({ kind: "service", origin: "https://a.test" });
    expect(store.get(env2t1, "terminal")).toBe("");
    expect(store.get(env2t1, "chat")).toBe("");
    expect(store.get(otherService, "terminal")).toBe("keep-other-service");
  });

  it("synchronously wipes drafts on access revocation and ignores writes while scope is closed", async () => {
    const store = createTerminalDraftStore();
    const access = createAccessScopeCoordinator(async () => undefined);
    const unbind = store.bindAccess(access);
    const env1 = target("https://a.test", "env-1", "t1");
    const env2 = target("https://a.test", "env-2", "t1");

    try {
      store.set(env1, "terminal", "unsent token");
      store.set(env1, "chat", "unsent prompt");
      store.set(env2, "terminal", "peer draft");

      const pending = access.clearEnvironment({ origin: "https://a.test", environmentId: "env-1" });
      // Cleared synchronously before the async erase resolves.
      expect(store.get(env1, "terminal")).toBe("");
      expect(store.get(env1, "chat")).toBe("");
      expect(store.get(env2, "terminal")).toBe("peer draft");
      await pending;

      // Fail-closed: writes to a closed scope are ignored until re-authorized.
      store.set(env1, "terminal", "late write");
      store.set(env1, "chat", () => "late restore");
      expect(store.get(env1, "terminal")).toBe("");
      expect(store.get(env1, "chat")).toBe("");

      await access.authorizeEnvironment({ origin: "https://a.test", environmentId: "env-1" });
      store.set(env1, "terminal", "after reauth");
      expect(store.get(env1, "terminal")).toBe("after reauth");

      const logout = access.clearService("https://a.test");
      expect(store.get(env1, "terminal")).toBe("");
      expect(store.get(env2, "terminal")).toBe("");
      await logout;

      store.set(env2, "chat", "after logout");
      expect(store.get(env2, "chat")).toBe("");
    } finally {
      unbind();
    }
  });

  it("keeps drafts strictly in memory without touching localStorage, SQLite, or SecureStore", () => {
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const store = createTerminalDraftStore();
    const term = target("https://a.test", "env-1", "t1");

    try {
      store.set(term, "terminal", "in-memory secret");
      store.set(term, "chat", "in-memory chat secret");
      expect(setItemSpy).not.toHaveBeenCalled();
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("ignores writes with an empty service origin so drafts cannot escape scope cleanup", () => {
    const store = createTerminalDraftStore();
    const unscoped = target("", "env-1", "t1");
    const whitespace = target("   ", "env-1", "t1");

    store.set(unscoped, "chat", "unscoped secret");
    store.set(whitespace, "terminal", "whitespace secret");

    expect(store.get(unscoped, "chat")).toBe("");
    expect(store.get(whitespace, "terminal")).toBe("");
  });
});

function botTarget(serviceOrigin: string, environmentId: string, botId: string): BotDraftTarget {
  return { serviceOrigin, environmentId, botId };
}

describe("createBotDraftStore", () => {
  it("stores drafts independently per bot identity and service origin, and wipes on scope revocation", async () => {
    const store = createBotDraftStore();
    const access = createAccessScopeCoordinator(async () => undefined);
    const unbind = store.bindAccess(access);
    const botA = botTarget("https://a.test", "env-1", "bot-1");
    const botB = botTarget("https://a.test", "env-2", "bot-1");
    const otherService = botTarget("https://b.test", "env-1", "bot-1");

    try {
      store.set(botA, "Deploy after tests pass");
      store.set(botA, (current) => `${current} today`);
      store.set(botB, "Review PR");
      store.set(otherService, "Other service draft");

      expect(store.get(botA)).toBe("Deploy after tests pass today");
      expect(store.get(botB)).toBe("Review PR");
      expect(store.get(otherService)).toBe("Other service draft");

      const pending = access.clearEnvironment({ origin: "https://a.test", environmentId: "env-1" });
      expect(store.get(botA)).toBe("");
      expect(store.get(botB)).toBe("Review PR");
      expect(store.get(otherService)).toBe("Other service draft");
      await pending;

      // Fail-closed while environment scope is closed.
      store.set(botA, "late bot draft");
      expect(store.get(botA)).toBe("");

      // Service sign-out clears remaining environments on that service only.
      const logout = access.clearService("https://a.test");
      expect(store.get(botB)).toBe("");
      expect(store.get(otherService)).toBe("Other service draft");
      await logout;

      // Empty service origins are never stored.
      const unscoped = botTarget("", "env-1", "bot-1");
      store.set(unscoped, "unscoped bot secret");
      expect(store.get(unscoped)).toBe("");
    } finally {
      unbind();
    }
  });
});
