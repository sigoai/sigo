import { describe, expect, it, vi } from "vitest";

import type { TerminalDraftTarget } from "./terminal-drafts.ts";
import { createTerminalInputWayStore, type TerminalInputWayStore } from "./terminal-input-way.ts";
import { inputPaneKey, terminalInputPane } from "./terminal-pane-key.ts";

const scope = { origin: "https://a.test", environmentId: "env-1" };

function target(address: string, environmentId = scope.environmentId): TerminalDraftTarget {
  return {
    serviceOrigin: scope.origin,
    environmentId,
    reference: { environmentId, coreId: "core-1", terminalId: address },
  };
}

function subscribe(ways: TerminalInputWayStore, pane: TerminalDraftTarget, listener: () => void) {
  return ways.byPane.subscribe(inputPaneKey(terminalInputPane(pane)), () => listener());
}

describe("terminal input way per pane", () => {
  it("starts every pane in the message box", () => {
    const ways = createTerminalInputWayStore();

    expect(ways.get(target("t1"))).toBe("messageBox");
  });

  it("remembers a manual switch for that pane only, until the pane is forgotten", () => {
    const ways = createTerminalInputWayStore();

    ways.choose(target("t1"), "directTyping");

    expect(ways.get(target("t1"))).toBe("directTyping");
    expect(ways.get(target("t2"))).toBe("messageBox");

    ways.forget(target("t1"));

    expect(ways.get(target("t1"))).toBe("messageBox");
  });

  it("lists the panes with a remembered choice in one scope", () => {
    const ways = createTerminalInputWayStore();
    ways.choose(target("t1"), "directTyping");
    ways.choose(target("t2", "env-2"), "directTyping");

    expect(ways.panes(scope)).toEqual([{ scope, coreId: "core-1", address: "t1" }]);
  });

  it("tells subscribers of that pane when its way changes", () => {
    const ways = createTerminalInputWayStore();
    const changed = vi.fn();
    const other = vi.fn();
    subscribe(ways, target("t1"), changed);
    subscribe(ways, target("t2"), other);

    ways.choose(target("t1"), "directTyping");
    ways.choose(target("t1"), "directTyping");
    ways.forget(target("t1"));

    expect(changed).toHaveBeenCalledTimes(2);
    expect(other).not.toHaveBeenCalled();
  });

  it("switches a pane on its own while it shows a full-screen program, and forgets that when the pane closes", () => {
    const ways = createTerminalInputWayStore();
    const changed = vi.fn();
    subscribe(ways, target("t1"), changed);

    ways.observe(target("t1"), { type: "screen", alternate: true });

    expect(ways.get(target("t1"))).toBe("directTyping");
    expect(ways.get(target("t2"))).toBe("messageBox");
    expect(ways.panes(scope)).toEqual([{ scope, coreId: "core-1", address: "t1" }]);

    ways.observe(target("t1"), { type: "screen", alternate: true });
    expect(changed).toHaveBeenCalledTimes(1);

    ways.forget(target("t1"));
    expect(ways.get(target("t1"))).toBe("messageBox");
    expect(ways.panes(scope)).toEqual([]);
  });

  it("keeps a manual switch made in a full-screen program after it exits", () => {
    const ways = createTerminalInputWayStore();

    ways.observe(target("t1"), { type: "screen", alternate: true });
    ways.choose(target("t1"), "messageBox");
    ways.observe(target("t1"), { type: "screen", alternate: false });

    expect(ways.get(target("t1"))).toBe("messageBox");
  });

  it("does not store panes whose reports change nothing", () => {
    const ways = createTerminalInputWayStore();

    ways.observe(target("t1"), { type: "screen", alternate: false });
    ways.observe(target("t1"), { type: "hardwareKeyboard", connected: false });

    expect(ways.panes(scope)).toEqual([]);
  });
});
