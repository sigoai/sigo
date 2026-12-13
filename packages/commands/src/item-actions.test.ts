import { describe, expect, it } from "vitest";

import type { AnyCommand, ExecutionContext } from "./command.ts";
import { alternateOpenAction, itemActions } from "./item-actions.ts";
import type { ItemRefOf } from "./item-ref.ts";
import type { PaletteItem } from "./palette-item.ts";
import { createCommandRegistry, runCommand } from "./registry.ts";

interface TestContext extends ExecutionContext {
  /** Core whose focused pane can take a split, if any. */
  readonly beside?: { environmentId: string; coreId: string };
  readonly favorites: Set<string>;
  readonly opened: string[];
}

type Terminal = ItemRefOf<"terminal">;

const enter = { macos: ["Enter"], windows: ["Enter"], linux: ["Enter"] };
const noKeys = { macos: [], windows: [], linux: [] };

const openTerminal: AnyCommand<TestContext> = {
  id: "open-terminal",
  title: "Open",
  subject: "terminal",
  defaultBindings: enter,
  availability: () => ({ available: true }),
  run: (context, ref: Terminal) => {
    context.opened.push(`open ${ref.address}`);
  },
};

const openBeside: AnyCommand<TestContext> = {
  id: "open-terminal-right-pane",
  title: "Open in right pane",
  subject: "terminal",
  defaultBindings: { macos: ["Meta+Enter"], windows: ["Ctrl+Enter"], linux: ["Ctrl+Enter"] },
  availability: (context, ref: Terminal) => {
    if (!context.beside) return { available: false, reason: "No pane to open beside" };
    if (context.beside.environmentId !== ref.environmentId)
      return { available: false, reason: "Terminal is on another computer" };
    return { available: true };
  },
  run: (context, ref: Terminal) => {
    context.opened.push(`beside ${ref.address}`);
  },
};

const favorite: AnyCommand<TestContext> = {
  id: "toggle-favorite:terminal",
  title: "Add to Favorites",
  subject: "terminal",
  defaultBindings: { macos: ["Meta+Shift+f"], windows: ["Ctrl+Shift+f"], linux: ["Ctrl+Shift+f"] },
  label: (context, ref: Terminal) =>
    context.favorites.has(ref.address) ? "Remove from Favorites" : "Add to Favorites",
  availability: () => ({ available: true }),
  run: () => undefined,
};

const closeTerminal: AnyCommand<TestContext> = {
  id: "close-terminal",
  title: "Close terminal",
  subject: "terminal",
  defaultBindings: noKeys,
  availability: () => ({ available: false, reason: "Computer offline" }),
  run: () => undefined,
};

const hiddenOnWindows: AnyCommand<TestContext> = {
  id: "reveal-in-finder",
  title: "Reveal in Finder",
  subject: "terminal",
  defaultBindings: noKeys,
  visible: (context) => context.platform === "macos",
  availability: () => ({ available: true }),
  run: () => undefined,
};

const settings: AnyCommand<TestContext> = {
  id: "settings",
  title: "Settings",
  subject: undefined,
  defaultBindings: noKeys,
  availability: () => ({ available: true }),
  run: () => undefined,
};

const registry = createCommandRegistry<TestContext>([
  settings,
  favorite,
  closeTerminal,
  hiddenOnWindows,
  openBeside,
  openTerminal,
]);

const ref: Terminal = {
  kind: "terminal",
  environmentId: "env-a",
  coreId: "core-1",
  address: "w1:p1",
};
const terminal: PaletteItem = {
  ref,
  title: "claude",
  searchTerms: [],
  primaryCommand: "open-terminal",
  alternateCommand: "open-terminal-right-pane",
  enterable: false,
};

function context(overrides: Partial<TestContext> = {}): TestContext {
  return { platform: "macos", favorites: new Set(), opened: [], ...overrides };
}

describe("itemActions", () => {
  it("lists the primary Command, then the alternate open, then the other Commands for the item's kind", () => {
    const actions = itemActions(
      registry,
      context({ beside: { environmentId: "env-a", coreId: "core-1" } }),
      terminal,
    );
    expect(actions.map(({ id, title }) => [id, title])).toEqual([
      ["open-terminal", "Open"],
      ["open-terminal-right-pane", "Open in right pane"],
      ["toggle-favorite:terminal", "Add to Favorites"],
      ["close-terminal", "Close terminal"],
      ["reveal-in-finder", "Reveal in Finder"],
    ]);
    expect(actions[1]?.bindings.macos).toEqual(["Meta+Enter"]);
  });

  it("keeps unavailable Commands with their reason but leaves out an alternate open that has no place", () => {
    const actions = itemActions(registry, context(), terminal);
    expect(actions.map(({ id }) => id)).not.toContain("open-terminal-right-pane");
    expect(actions.find(({ id }) => id === "close-terminal")?.availability).toEqual({
      available: false,
      reason: "Computer offline",
    });
  });

  it("titles Commands by the subject's current state and hides Commands invisible on this platform", () => {
    const actions = itemActions(
      registry,
      context({ platform: "windows", favorites: new Set(["w1:p1"]) }),
      terminal,
    );
    expect(actions.map(({ title }) => title)).toEqual([
      "Open",
      "Remove from Favorites",
      "Close terminal",
    ]);
  });

  it("lists no Commands of other kinds and none without a subject", () => {
    const space: PaletteItem = {
      ref: { kind: "space", environmentId: "env-a", coreId: "core-1", spaceId: "sp-1" },
      title: "sigo",
      searchTerms: [],
      primaryCommand: "open-space",
      enterable: true,
    };
    expect(itemActions(registry, context(), space)).toEqual([]);
  });
});

describe("alternateOpenAction", () => {
  it("is the item's alternate open Command when it can run for this item now", () => {
    const action = alternateOpenAction(
      registry,
      context({ beside: { environmentId: "env-a", coreId: "core-1" } }),
      terminal,
    );
    expect(action?.id).toBe("open-terminal-right-pane");
    expect(action?.title).toBe("Open in right pane");
  });

  it("is absent when the place is unavailable, such as a terminal on another computer", () => {
    expect(
      alternateOpenAction(
        registry,
        context({ beside: { environmentId: "env-b", coreId: "core-1" } }),
        terminal,
      ),
    ).toBeUndefined();
    expect(alternateOpenAction(registry, context(), terminal)).toBeUndefined();
  });

  it("is absent when the item has no alternate open or it is not registered", () => {
    const { alternateCommand: _, ...plain } = terminal;
    const beside = context({ beside: { environmentId: "env-a", coreId: "core-1" } });
    expect(alternateOpenAction(registry, beside, plain)).toBeUndefined();
    expect(
      alternateOpenAction(registry, beside, { ...terminal, alternateCommand: "missing" }),
    ).toBeUndefined();
  });

  it("runs only through the registry, which checks availability again", () => {
    const opened: string[] = [];
    const later = context({ opened });
    expect(runCommand(registry, "open-terminal-right-pane", later, ref)).toEqual({
      status: "unavailable",
      reason: "No pane to open beside",
    });
    expect(opened).toEqual([]);
  });
});
