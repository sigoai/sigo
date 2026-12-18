import { createAccessScopeCoordinator } from "@sigo/state/react";
import { describe, expect, it } from "vitest";

import {
  createTerminalInputStorage,
  type TerminalInputKvStorage,
} from "./storage/terminal-input-storage.ts";
import type { TerminalDraftTarget } from "./terminal-drafts.ts";
import { createTerminalHistoryStore, stepHistory, type HistoryRecall } from "./terminal-history.ts";

function memoryKv(): TerminalInputKvStorage {
  const map = new Map<string, string>();
  return {
    getAllKeys: () => [...map.keys()],
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function target(environmentId: string, address = "t1"): TerminalDraftTarget {
  return {
    serviceOrigin: "https://a.test",
    environmentId,
    reference: { environmentId, coreId: "core-1", terminalId: address },
  };
}

describe("terminal history store", () => {
  it("keeps sends per pane across restarts, newest first", () => {
    const kv = memoryKv();
    const before = createTerminalHistoryStore(createTerminalInputStorage(kv));
    before.record(target("env-1"), "first");
    before.record(target("env-1"), "second");
    before.record(target("env-1", "t2"), "other pane");

    const restarted = createTerminalHistoryStore(createTerminalInputStorage(kv));
    expect(restarted.entries(target("env-1"))).toEqual(["second", "first"]);
    expect(restarted.entries(target("env-1", "t2"))).toEqual(["other pane"]);
  });

  it("drops a pane's history when the pane closes", () => {
    const history = createTerminalHistoryStore(createTerminalInputStorage(memoryKv()));
    history.record(target("env-1"), "sent");
    history.forget(target("env-1"));
    expect(history.entries(target("env-1"))).toEqual([]);
  });

  it("neither records nor reveals history while the scope is closed", async () => {
    const history = createTerminalHistoryStore(createTerminalInputStorage(memoryKv()));
    const access = createAccessScopeCoordinator(async () => undefined);
    const unbind = history.bindAccess(access);
    try {
      history.record(target("env-1"), "before revocation");
      await access.clearEnvironment({ origin: "https://a.test", environmentId: "env-1" });
      history.record(target("env-1"), "late");
      expect(history.entries(target("env-1"))).toEqual([]);
      await access.authorizeEnvironment({ origin: "https://a.test", environmentId: "env-1" });
      expect(history.entries(target("env-1"))).toEqual(["before revocation"]);
    } finally {
      unbind();
    }
  });
});

describe("stepHistory", () => {
  const entries = ["newest", "middle", "oldest"];

  function walk(
    keys: readonly ("previous" | "next")[],
    draft = "",
  ): { draft: string; recall: HistoryRecall | undefined } {
    let state: { draft: string; recall: HistoryRecall | undefined } = { draft, recall: undefined };
    for (const key of keys) state = stepHistory(entries, state.draft, state.recall, key) ?? state;
    return state;
  }

  it("recalls the last send on Up in an empty box and goes further back on each Up", () => {
    expect(walk(["previous"]).draft).toBe("newest");
    expect(walk(["previous", "previous"]).draft).toBe("middle");
    expect(walk(["previous", "previous", "previous", "previous"]).draft).toBe("oldest");
  });

  it("walks forward on Down and empties the box past the newest send", () => {
    expect(walk(["previous", "previous", "next"]).draft).toBe("newest");
    expect(walk(["previous", "next"])).toEqual({ draft: "", recall: undefined });
  });

  it("leaves a typed draft alone", () => {
    expect(stepHistory(entries, "typed", undefined, "previous")).toBeUndefined();
    expect(stepHistory(entries, "newest!", { index: 0, text: "newest" }, "previous")).toBe(
      undefined,
    );
  });

  it("does nothing without history or on Down in an empty box", () => {
    expect(stepHistory([], "", undefined, "previous")).toBeUndefined();
    expect(stepHistory(entries, "", undefined, "next")).toBeUndefined();
  });
});
