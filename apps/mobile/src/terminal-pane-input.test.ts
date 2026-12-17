import type { EnvironmentDirectory } from "@sigo/environment/contract";
import { describe, expect, it } from "vitest";

import {
  createTerminalInputStorage,
  type TerminalInputKvStorage,
} from "./storage/terminal-input-storage.ts";
import { createTerminalDraftStore, type TerminalDraftTarget } from "./terminal-drafts.ts";
import { createTerminalHistoryStore } from "./terminal-history.ts";
import { createTerminalInputWayStore } from "./terminal-input-way.ts";
import { forgetClosedPanes } from "./terminal-pane-input.ts";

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

const scope = { origin: "https://a.test", environmentId: "env-1" };

function target(coreId: string, address: string): TerminalDraftTarget {
  return {
    serviceOrigin: scope.origin,
    environmentId: scope.environmentId,
    reference: { environmentId: scope.environmentId, coreId, terminalId: address },
  };
}

function directory(
  cores: { coreId: string; addresses: string[]; freshness?: "fresh" | "stale" | "syncing" }[],
): EnvironmentDirectory {
  return {
    environmentId: scope.environmentId,
    name: "",
    cores: cores.map(({ coreId, addresses, freshness }) => ({
      coreId,
      name: "",
      ...(freshness && { freshness }),
      terminals: addresses.map((terminalId) => ({
        terminalId,
        name: null,
        title: "",
        state: "live",
      })),
    })),
  };
}

function setup() {
  const storage = createTerminalInputStorage(memoryKv());
  const drafts = createTerminalDraftStore({ persistence: storage });
  const history = createTerminalHistoryStore(storage);
  const inputWays = createTerminalInputWayStore();
  for (const pane of [target("core-1", "t1"), target("core-1", "t2"), target("core-2", "t1")]) {
    drafts.set(pane, "terminal", `draft ${pane.reference.terminalId}`);
    history.record(pane, `sent ${pane.reference.terminalId}`);
  }
  return { storage, drafts, history, inputWays, stores: { storage, drafts, history, inputWays } };
}

describe("forgetClosedPanes", () => {
  it("clears the draft and history of a pane its fresh core no longer lists", () => {
    const { drafts, history, stores } = setup();

    forgetClosedPanes(
      scope,
      directory([
        { coreId: "core-1", addresses: ["t1"] },
        { coreId: "core-2", addresses: ["t1"] },
      ]),
      stores,
    );

    expect(drafts.get(target("core-1", "t2"), "terminal")).toBe("");
    expect(history.entries(target("core-1", "t2"))).toEqual([]);
    expect(drafts.get(target("core-1", "t1"), "terminal")).toBe("draft t1");
    expect(history.entries(target("core-2", "t1"))).toEqual(["sent t1"]);
  });

  it("keeps panes of a missing or reconciling core, and everything in a stale directory", () => {
    const { drafts, stores } = setup();

    forgetClosedPanes(
      scope,
      directory([{ coreId: "core-1", addresses: [], freshness: "syncing" }]),
      stores,
    );
    forgetClosedPanes(
      scope,
      { ...directory([{ coreId: "core-2", addresses: [] }]), freshness: "stale" },
      stores,
    );

    expect(drafts.get(target("core-1", "t1"), "terminal")).toBe("draft t1");
    expect(drafts.get(target("core-1", "t2"), "terminal")).toBe("draft t2");
    expect(drafts.get(target("core-2", "t1"), "terminal")).toBe("draft t1");
  });

  it("resets a closed pane's way of typing, also when it has no stored draft or history", () => {
    const { inputWays, stores } = setup();
    inputWays.choose(target("core-1", "t2"), "directTyping");
    inputWays.choose(target("core-1", "t3"), "directTyping");
    inputWays.choose(target("core-1", "t1"), "directTyping");

    forgetClosedPanes(scope, directory([{ coreId: "core-1", addresses: ["t1"] }]), stores);

    expect(inputWays.get(target("core-1", "t2"))).toBe("messageBox");
    expect(inputWays.get(target("core-1", "t3"))).toBe("messageBox");
    expect(inputWays.get(target("core-1", "t1"))).toBe("directTyping");
  });

  it("forgets a closed pane's way of typing when the scope names its Service in another form, with nothing stored", () => {
    const { inputWays, stores } = setup();
    const written = " https://A.test/ ";
    const closed: TerminalDraftTarget = {
      serviceOrigin: written,
      environmentId: scope.environmentId,
      reference: { environmentId: scope.environmentId, coreId: "core-1", terminalId: "t3" },
    };
    inputWays.choose(closed, "directTyping");

    forgetClosedPanes(
      { origin: written, environmentId: scope.environmentId },
      directory([{ coreId: "core-1", addresses: ["t1"] }]),
      stores,
    );

    expect(inputWays.get(closed)).toBe("messageBox");
    expect(inputWays.get(target("core-1", "t3"))).toBe("messageBox");
  });
});
