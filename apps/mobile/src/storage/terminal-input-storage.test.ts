import { describe, expect, it } from "vitest";

import {
  createTerminalInputStorage,
  MAX_TERMINAL_HISTORY_ENTRIES,
  type TerminalInputKvStorage,
  type TerminalInputPane,
} from "./terminal-input-storage.ts";

function memoryStorage(): { map: Map<string, string>; storage: TerminalInputKvStorage } {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getAllKeys: () => [...map.keys()],
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
      removeItem: (key) => {
        map.delete(key);
      },
    },
  };
}

function pane(origin: string, environmentId: string, address = "t1"): TerminalInputPane {
  return { scope: { origin, environmentId }, coreId: "core-1", address };
}

describe("terminal input storage", () => {
  it("keeps a pane's draft across a new storage instance (app restart)", () => {
    const { storage } = memoryStorage();
    createTerminalInputStorage(storage).saveDraft(pane("https://a.test", "env-1"), "half a prompt");

    const restarted = createTerminalInputStorage(storage);
    expect(restarted.loadDraft(pane("https://a.test/", "env-1"))).toBe("half a prompt");
    expect(restarted.loadDraft(pane("https://a.test", "env-1", "t2"))).toBe("");
  });

  it("removes the stored draft when it becomes empty", () => {
    const { map, storage } = memoryStorage();
    const input = createTerminalInputStorage(storage);
    input.saveDraft(pane("https://a.test", "env-1"), "draft");
    input.saveDraft(pane("https://a.test", "env-1"), "");
    expect(map.size).toBe(0);
  });

  it("returns history newest first and keeps only the latest 50 sends", () => {
    const { storage } = memoryStorage();
    const input = createTerminalInputStorage(storage);
    const target = pane("https://a.test", "env-1");
    for (let index = 1; index <= 52; index += 1) input.appendHistory(target, `send ${index}`);

    const history = createTerminalInputStorage(storage).loadHistory(target);
    expect(MAX_TERMINAL_HISTORY_ENTRIES).toBe(50);
    expect(history).toHaveLength(50);
    expect(history[0]).toBe("send 52");
    expect(history.at(-1)).toBe("send 3");
  });

  it("does not record an immediate repeat of the newest send", () => {
    const { storage } = memoryStorage();
    const input = createTerminalInputStorage(storage);
    const target = pane("https://a.test", "env-1");
    input.appendHistory(target, "git status");
    input.appendHistory(target, "git status");
    input.appendHistory(target, "ls");
    input.appendHistory(target, "git status");
    expect(input.loadHistory(target)).toEqual(["git status", "ls", "git status"]);
  });

  it("drops malformed history records", () => {
    const { map, storage } = memoryStorage();
    const input = createTerminalInputStorage(storage);
    const target = pane("https://a.test", "env-1");
    input.appendHistory(target, "ok");
    const [key] = [...map.keys()];
    map.set(key ?? "", JSON.stringify([1, 2]));
    expect(input.loadHistory(target)).toEqual([]);
    expect(map.size).toBe(0);
  });

  it("forgets one pane and lists the panes that still have input", () => {
    const { storage } = memoryStorage();
    const input = createTerminalInputStorage(storage);
    const first = pane("https://a.test", "env-1", "t1");
    const second = pane("https://a.test", "env-1", "w:1/p 2");
    const otherEnvironment = pane("https://a.test", "env-2", "t1");
    input.saveDraft(first, "a");
    input.appendHistory(first, "a");
    input.appendHistory(second, "b");
    input.saveDraft(otherEnvironment, "c");

    expect(input.listPanes({ origin: "https://a.test", environmentId: "env-1" })).toEqual([
      first,
      second,
    ]);
    input.forgetPane(first);
    expect(input.loadDraft(first)).toBe("");
    expect(input.loadHistory(first)).toEqual([]);
    expect(input.listPanes({ origin: "https://a.test", environmentId: "env-1" })).toEqual([second]);
  });

  it("erases one Environment or a whole Service and leaves other scopes alone", () => {
    const { storage } = memoryStorage();
    const input = createTerminalInputStorage(storage);
    const env1 = pane("https://a.test", "env-1");
    const env2 = pane("https://a.test", "env-2");
    const otherService = pane("https://b.test", "env-1");
    for (const target of [env1, env2, otherService]) {
      input.saveDraft(target, "draft");
      input.appendHistory(target, "sent");
    }

    input.erase({ kind: "environment", origin: "https://a.test/", environmentId: "env-1" });
    expect(input.loadDraft(env1)).toBe("");
    expect(input.loadHistory(env1)).toEqual([]);
    expect(input.loadDraft(env2)).toBe("draft");

    input.erase({ kind: "service", origin: "https://a.test" });
    expect(input.loadHistory(env2)).toEqual([]);
    expect(input.loadDraft(otherService)).toBe("draft");
    expect(input.loadHistory(otherService)).toEqual(["sent"]);
  });

  it("throws when an erasure deletion fails so the access fence stays closed", () => {
    const { storage } = memoryStorage();
    const input = createTerminalInputStorage({
      ...storage,
      removeItem: () => {
        throw new Error("disk full");
      },
    });
    input.saveDraft(pane("https://a.test", "env-1"), "secret");
    expect(() => input.erase({ kind: "service", origin: "https://a.test" })).toThrow("disk full");
  });
});
