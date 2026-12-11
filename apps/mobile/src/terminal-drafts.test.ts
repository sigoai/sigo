import { createAccessScopeCoordinator } from "@sigo/state/react";
import { describe, expect, it, vi } from "vitest";

import {
  createTerminalDraftStore,
  terminalDraftTargetFromLink,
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
});
