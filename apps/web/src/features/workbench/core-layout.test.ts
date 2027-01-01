// @vitest-environment node
import { readFile } from "node:fs/promises";

import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { applyLayoutEdit, type LayoutReceipt } from "@sigo/layout/client";
import type { LayoutEdit, LayoutSnapshot, VersionedLayout } from "@sigo/layout/contract";
import { loadBindings, type Bindings } from "@sigo/terminal-engine/bindings";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { CoreLayout, PaneMoveIncomplete } from "./core-layout.ts";
import { layoutFailure } from "./layout-failure.ts";

// The real scene from the wasm engine, and a computer that keeps the layout in memory.
vi.mock("@sigo/layout/client", async (original) => ({
  ...(await original<typeof import("@sigo/layout/client")>()),
  applyLayoutEdit: vi.fn(),
}));

let bindings: Bindings;
beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: URL | string) => {
    const bytes = await readFile(new URL(url));
    return new Response(bytes, { headers: { "Content-Type": "application/wasm" } });
  });
  bindings = await loadBindings();
  vi.unstubAllGlobals();
});

type Space = LayoutSnapshot["spaces"][number];
const tab = (id: string, terminal: string) => ({
  id,
  root: { id: `${id}-pane`, type: "block", content: { terminal } },
});
const space = (id: string, ...tabs: Space["tabs"]): Space => ({ id, name: id, tabs });

class Computer {
  layout: VersionedLayout;
  readonly ended: string[] = [];
  refusesToEnd = false;
  /** Without it, the target of a split went away on another device. */
  splits = false;
  /** Runs before the next edit, as another device would. */
  meanwhile: (() => void | Promise<void>) | undefined;

  constructor(...spaces: Space[]) {
    this.layout = { version: 1, value: { spaces } };
    vi.mocked(applyLayoutEdit).mockImplementation((_rpc, edit, onConflict) =>
      this.#edit(edit, onConflict),
    );
  }

  readonly rpc = {
    unary: async (_method: unknown, request: { reference: { terminalId: string } }) => {
      if (this.refusesToEnd) throw new Error("offline");
      this.ended.push(request.reference.terminalId);
      return {};
    },
  } as unknown as DaemonRpcClient;

  write(spaces: Space[]): VersionedLayout {
    this.layout = { version: this.layout.version + 1, value: { spaces } };
    return this.layout;
  }

  async #edit(
    { intent, version }: LayoutEdit,
    onConflict?: (layout: VersionedLayout) => Promise<void> | void,
  ): Promise<LayoutReceipt> {
    const { meanwhile } = this;
    this.meanwhile = undefined;
    await meanwhile?.();
    if (version !== this.layout.version) await onConflict?.(this.layout);
    const spaces = this.layout.value?.spaces ?? [];
    switch (intent.kind) {
      case "close-tab": {
        const left = spaces
          .map((each) =>
            each.id === intent.spaceId
              ? { ...each, tabs: each.tabs.filter(({ id }) => id !== intent.tabId) }
              : each,
          )
          .filter(({ tabs }) => tabs.length > 0);
        return { snapshot: this.write(left), obsolete: false };
      }
      case "split-pane": {
        if (!this.splits) return { snapshot: this.layout, obsolete: true };
        const { terminal } = intent;
        const paneId = "placed";
        const next = spaces.map((each) => ({
          ...each,
          tabs: each.tabs.map((one) =>
            one.id === intent.tabId
              ? {
                  ...one,
                  root: {
                    id: "split",
                    type: "row",
                    children: [one.root, { id: paneId, type: "block", content: { terminal } }],
                  },
                }
              : one,
          ),
        }));
        return { snapshot: this.write(next), obsolete: false, createdPaneId: paneId };
      }
      case "restore-closed": {
        const { closedSpace, tabIndex } = intent;
        const there = spaces.find(({ id }) => id === closedSpace.id);
        const next = there
          ? spaces.map((each) =>
              each === there
                ? { ...each, tabs: each.tabs.toSpliced(tabIndex, 0, ...closedSpace.tabs) }
                : each,
            )
          : [...spaces, closedSpace];
        const [restored] = closedSpace.tabs;
        return {
          snapshot: this.write(next),
          obsolete: false,
          restored: {
            spaceId: closedSpace.id,
            tabId: restored?.id ?? "",
            paneId: "",
            moved: false,
            alreadyOpen: false,
            exited: 0,
          },
        };
      }
      default:
        throw new Error(`Not needed here: ${intent.kind}`);
    }
  }
}

const NAMES = { space: "sigo", terminals: { t1: "zsh", t2: "vim" } };

function open(...spaces: Space[]) {
  const computer = new Computer(...spaces);
  const layout = new CoreLayout({
    environmentId: "env",
    coreId: "core",
    rpc: computer.rpc,
    scene: new bindings.LayoutScene(),
  });
  layout.follow(computer.layout);
  const tabIds = () =>
    layout.store.getState().layout.value?.spaces.flatMap(({ tabs }) => tabs.map(({ id }) => id));
  return { computer, layout, tabIds };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("the program of a closed tab ends only when its notice goes", async () => {
  const { computer, layout, tabIds } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  layout.showTab({ spaceId: "s", tabId: "b" });
  await layout.close({ spaceId: "s", tabId: "b" }, NAMES);

  expect(tabIds()).toEqual(["a"]);
  expect(layout.store.getState().fronts).toEqual({ s: "a" });
  expect(layout.store.getState().notice).toMatchObject({ text: "Closed vim", canUndo: true });
  await vi.advanceTimersByTimeAsync(4_900);
  expect(computer.ended).toEqual([]);
  await vi.advanceTimersByTimeAsync(200);
  expect(computer.ended).toEqual(["t2"]);
  expect(layout.store.getState().notice).toBeUndefined();
});

test("closing the notice by hand ends the program at once", async () => {
  const { computer, layout } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  await layout.close({ spaceId: "s", tabId: "b" }, NAMES);
  layout.holdNotice(true);
  layout.closeNotice();
  expect(layout.store.getState().notice).toBeUndefined();
  await vi.advanceTimersByTimeAsync(0);
  expect(computer.ended).toEqual(["t2"]);
});

test("undo brings the same tab back in front, and its program runs on", async () => {
  const { computer, layout, tabIds } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  layout.showTab({ spaceId: "s", tabId: "a" });
  await layout.close({ spaceId: "s", tabId: "a" }, NAMES);
  await expect(layout.undo()).resolves.toEqual({ spaceId: "s", tabId: "a" });

  expect(tabIds()).toEqual(["a", "b"]);
  expect(layout.store.getState().fronts).toEqual({ s: "a" });
  expect(layout.store.getState().notice).toBeUndefined();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(computer.ended).toEqual([]);
});

test("a program does not end while its undo is on the way", async () => {
  const { computer, layout, tabIds } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  await layout.close({ spaceId: "s", tabId: "a" }, NAMES);
  computer.meanwhile = () => new Promise((resolve) => void setTimeout(resolve, 8_000));
  const undone = layout.undo();
  await vi.advanceTimersByTimeAsync(8_100);
  await undone;
  expect(tabIds()).toEqual(["a", "b"]);
  expect(computer.ended).toEqual([]);
});

test("an undo that failed can be tried again for the time of the notice", async () => {
  const { computer, layout, tabIds } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  await layout.close({ spaceId: "s", tabId: "a" }, NAMES);
  computer.meanwhile = () => {
    throw new Error("offline");
  };
  await vi.advanceTimersByTimeAsync(4_900);
  await expect(layout.undo()).rejects.toThrow("offline");
  await vi.advanceTimersByTimeAsync(4_900);
  expect(computer.ended).toEqual([]);
  await layout.undo();
  expect(tabIds()).toEqual(["a", "b"]);
});

test("closing a Space restores every tab and keeps a failed undo available", async () => {
  const { layout, computer, tabIds } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  layout.showTab({ spaceId: "s", tabId: "a" });
  await layout.closeSpace("s", NAMES);
  expect(tabIds()).toEqual([]);
  computer.meanwhile = () => {
    throw new Error("offline");
  };
  await expect(layout.undo()).rejects.toThrow("offline");
  await layout.undo();
  expect(tabIds()).toEqual(["a", "b"]);
  expect(layout.store.getState().fronts["s"]).toBe("a");
  expect(computer.ended).toEqual([]);
});

test("a Space with more tabs than the close history comes back whole", async () => {
  const tabs = Array.from({ length: 21 }, (_, i) => tab("a" + i, "t" + i));
  const { layout, tabIds, computer } = open(space("s", ...tabs));
  await layout.closeSpace("s", NAMES);
  expect(tabIds()).toEqual([]);
  const notice = layout.store.getState().notice;
  await layout.undo();
  await vi.runAllTimersAsync();
  expect(notice?.text).toBe("Closed sigo and its 21 terminals");
  expect(tabIds()).toEqual(tabs.map(({ id }) => id));
  expect(computer.ended).toEqual([]);
});

test("removing a worktree stops closing tabs if another edit reaches this page first", async () => {
  const { layout, computer, tabIds } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  vi.mocked(applyLayoutEdit).mockImplementationOnce(async () => {
    const snapshot = computer.write([space("s", tab("b", "t2"))]);
    layout.follow(computer.write([space("s", tab("b", "t2"), tab("c", "t3"))]));
    return { snapshot, obsolete: false };
  });
  await expect(layout.endSpace("s", 1)).rejects.toThrow("The Space changed.");
  expect(tabIds()).toEqual(["b", "c"]);
});

test("a failed Space close leaves every completed close undoable", async () => {
  const { layout, computer, tabIds } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  layout.showTab({ spaceId: "s", tabId: "a" });
  computer.meanwhile = () => {
    computer.meanwhile = () => {
      throw new Error("offline");
    };
  };
  const failure = await layout.closeSpace("s", NAMES).catch(layoutFailure);
  expect(failure).toBe("The last step failed. Use Undo to restore the closed tabs.");
  expect(layout.store.getState().notice).toMatchObject({ text: "Closed 1 tab", canUndo: true });
  expect(tabIds()).toEqual(["a"]);
  await layout.undo();
  expect(tabIds()).toEqual(["a", "b"]);
  await vi.runAllTimersAsync();
  expect(computer.ended).toEqual([]);
});

test("a retry of a partial Space undo restores only the outstanding tabs", async () => {
  const { layout, computer, tabIds } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  layout.showTab({ spaceId: "s", tabId: "a" });
  await layout.closeSpace("s", NAMES, ["t1", "t2"]);
  expect(layout.store.getState().notice?.text).toBe("Closed sigo and its 2 agents");
  computer.meanwhile = () => {
    computer.meanwhile = () => {
      throw new Error("offline");
    };
  };
  await expect(layout.undo()).rejects.toThrow("offline");
  expect(tabIds()).toEqual(["a"]);
  await layout.undo();
  expect(tabIds()).toEqual(["a", "b"]);
  await vi.runAllTimersAsync();
  expect(computer.ended).toEqual([]);
});

test("the last tab closes its Space, and undo brings both back", async () => {
  const { layout, tabIds } = open(space("s", tab("a", "t1")), space("other", tab("b", "t2")));
  layout.showTab({ spaceId: "s", tabId: "a" });
  await layout.close({ spaceId: "s", tabId: "a" }, NAMES);
  expect(layout.store.getState().notice?.detail).toContain("sigo closed too");
  expect(tabIds()).toEqual(["b"]);
  await layout.undo();
  expect(tabIds()).toEqual(["b", "a"]);
});

test("a notice under the pointer stays, and the next one is not held by it", async () => {
  const { computer, layout } = open(space("s", tab("a", "t1"), tab("b", "t2"), tab("c", "t3")));
  await layout.close({ spaceId: "s", tabId: "a" }, NAMES);
  layout.holdNotice(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(computer.ended).toEqual([]);

  await layout.close({ spaceId: "s", tabId: "b" }, NAMES);
  expect(layout.store.getState().notice?.text).toBe("Closed 2 terminals");
  await vi.advanceTimersByTimeAsync(5_100);
  expect(computer.ended).toEqual(["t1", "t2"]);
});

test("a program that is shown again on another device is not ended", async () => {
  const { computer, layout } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  await layout.close({ spaceId: "s", tabId: "a" }, NAMES);
  layout.follow(computer.write([space("s", tab("b", "t2"), tab("again", "t1"))]));
  await vi.advanceTimersByTimeAsync(5_100);
  expect(computer.ended).toEqual([]);
});

test("a program that did not end is reported", async () => {
  const { computer, layout } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  computer.refusesToEnd = true;
  await layout.close({ spaceId: "s", tabId: "a" }, NAMES);
  await vi.advanceTimersByTimeAsync(5_100);
  expect(layout.store.getState().notice).toMatchObject({
    variant: "stuck",
    text: "Could not end 1 program",
  });
});

test("an edit of another device meanwhile is kept, and an older layout changes nothing", async () => {
  const { computer, layout, tabIds } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  const old = computer.layout;
  computer.meanwhile = () =>
    void computer.write([space("s", tab("a", "t1"), tab("b", "t2"), tab("desktop", "t3"))]);
  await layout.close({ spaceId: "s", tabId: "a" }, NAMES);
  expect(tabIds()).toEqual(["b", "desktop"]);
  layout.follow(old);
  expect(tabIds()).toEqual(["b", "desktop"]);
  expect(layout.knew("desktop")).toBe(true);
  expect(layout.knew("never")).toBe(false);
});

const pair = (id: string, ...terminals: string[]) => ({
  id,
  root: {
    id: `${id}-split`,
    type: "row",
    children: terminals.map((terminal) => ({
      id: `${id}-${terminal}`,
      type: "block",
      content: { terminal },
    })),
  },
});

test("a pane stays in its tab when the tab it goes to is gone", async () => {
  const { computer, layout } = open(space("s", pair("a", "t1", "t2"), tab("b", "t3")));
  const before = computer.layout;
  const place = { spaceId: "s", tabId: "a", paneId: "a-t2" };
  expect(await layout.movePaneOut(place, "b")).toBeUndefined();
  expect(await layout.movePaneOut(place, "never")).toBeUndefined();
  expect(computer.layout).toEqual(before);
});

test("a pane that could not close at its old place shows at both, and the page says so", async () => {
  const { layout, tabIds } = open(space("s", pair("a", "t1", "t2")));
  const place = { spaceId: "s", tabId: "a", paneId: "a-t2" };
  // This computer does not take the second step.
  await expect(layout.movePaneOut(place)).rejects.toBeInstanceOf(PaneMoveIncomplete);
  expect(tabIds()).toHaveLength(2);
  expect(layout.store.getState().fronts["s"]).toBe(tabIds()?.[1]);
});

test("a terminal over the panes becomes one of them, in front and with the keyboard once", async () => {
  const { computer, layout } = open(space("s", tab("a", "t1")));
  computer.splits = true;
  const beside = { spaceId: "s", tabId: "a", paneId: "a-pane" };
  await expect(layout.placeTerminal(beside, "t9")).resolves.toBe(true);
  expect(layout.store.getState().focused).toEqual({ a: "placed" });
  expect(layout.takeFresh("placed")).toBe(true);
  expect(layout.takeFresh("placed")).toBe(false);
});

test("a terminal does not become a pane beside one that is gone", async () => {
  const { computer, layout } = open(space("s", tab("a", "t1")));
  const before = computer.layout;
  const gone = { spaceId: "s", tabId: "a", paneId: "never" };
  await expect(layout.placeTerminal(gone, "t9")).resolves.toBe(false);
  expect(computer.layout).toEqual(before);
});

test("the program of a closed tab runs on while its terminal is in a peek", async () => {
  const { computer, layout } = open(space("s", tab("a", "t1"), tab("b", "t2")));
  await layout.close({ spaceId: "s", tabId: "a" }, NAMES);
  layout.peek("t1");
  await vi.advanceTimersByTimeAsync(5_100);
  expect(computer.ended).toEqual([]);
  layout.peek(undefined);
  await layout.close({ spaceId: "s", tabId: "b" }, NAMES);
  await vi.advanceTimersByTimeAsync(5_100);
  expect(computer.ended).toEqual(["t2"]);
});

test("finds the pane on each side of the focused one, and none past the edge", () => {
  const leaf = (id: string) => ({ id, type: "block" as const, content: { terminal: `t-${id}` } });
  const right = { id: "column", type: "column" as const, children: [leaf("top"), leaf("bottom")] };
  const root = { id: "row", type: "row" as const, children: [leaf("left"), right] };
  const { layout } = open(space("s1", { id: "a", root }));
  layout.showTab({ spaceId: "s1", tabId: "a" });
  layout.focusPane("top");
  expect(layout.paneToward("left")).toBe("left");
  expect(layout.paneToward("down")).toBe("bottom");
  expect(layout.paneToward("right")).toBeUndefined();
  expect(layout.paneToward("up")).toBeUndefined();
});

test("a failure while closing leaves the Space open, so the notice must describe the actual close", async () => {
  const { layout, computer, tabIds } = open(
    space("s", tab("a", "t1"), tab("b", "t2"), tab("c", "t3")),
  );
  layout.showTab({ spaceId: "s", tabId: "a" });
  computer.meanwhile = () => {
    computer.meanwhile = () => {
      throw new Error("offline");
    };
  };
  await expect(layout.closeSpace("s", NAMES)).rejects.toThrow("The Space closed only in part.");
  expect(tabIds()).toEqual(["a", "c"]);
  const notice = layout.store.getState().notice;
  await layout.undo();
  expect(tabIds()).toEqual(["a", "b", "c"]);
  expect(notice?.text).toBe("Closed 1 tab");
});

test("a retry of an interrupted undo returns to the original front tab", async () => {
  const { layout, computer, tabIds } = open(
    space("s", tab("a", "t1"), tab("b", "t2"), tab("c", "t3")),
  );
  layout.showTab({ spaceId: "s", tabId: "b" });
  await layout.closeSpace("s", NAMES);
  computer.meanwhile = () => {
    computer.meanwhile = () => {
      throw new Error("offline");
    };
  };
  await expect(layout.undo()).rejects.toThrow("offline");
  expect(tabIds()).toEqual(["b"]);
  const place = await layout.undo();
  expect(tabIds()).toEqual(["a", "b", "c"]);
  expect(computer.ended).toEqual([]);
  expect(place).toEqual({ spaceId: "s", tabId: "b" });
  expect(layout.store.getState().fronts.s).toBe("b");
});

test("a partial close beyond the history limit restores all its tabs together", async () => {
  const tabs = Array.from({ length: 22 }, (_, i) => tab("a" + i, "t" + i));
  const { layout, computer, tabIds } = open(space("s", ...tabs));
  layout.showTab({ spaceId: "s", tabId: "a0" });
  let remaining = 21;
  const interrupt = () => {
    if (remaining-- === 0) throw new Error("offline");
    computer.meanwhile = interrupt;
  };
  computer.meanwhile = interrupt;
  await expect(layout.closeSpace("s", NAMES)).rejects.toThrow("The Space closed only in part.");
  expect(tabIds()).toEqual(["a0"]);
  expect(layout.store.getState().notice?.text).toBe("Closed 21 tabs");
  await layout.undo();
  await vi.runAllTimersAsync();
  expect(tabIds()).toEqual(tabs.map(({ id }) => id));
  expect(computer.ended).toEqual([]);
});
