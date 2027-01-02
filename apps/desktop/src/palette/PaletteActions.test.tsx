import { expect, open, test } from "nsh/test";
import type { LayoutCommand, SidebarSpacesSliceVm } from "sigo-native";

import { makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import { ROW_ACTIONS_PROJECTION } from "./palette-fixture-row-actions.ts";
import { loadPaletteFavorites } from "./palette-model.ts";
import { actionsForPaletteRow } from "./palette-row-actions.ts";

type Call = readonly [name: string, ...args: unknown[]];

/** Opens the palette on `row` and records what reaches the native side. */
async function openOn(row: string, answer: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const record =
    (name: string, result?: unknown) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return result;
    };
  const app = await open("./PaletteActions.fixture.tsx", {
    platform: "macos",
    width: 1200,
    height: 800,
    storage: { palette_row: row },
    modules: {
      nsh: { "Clipboard.writeText": record("clipboard") },
      "sigo-native": {
        "SigoLayout.dispatch": (intent: LayoutCommand) => {
          calls.push(["layout", intent]);
          return answer;
        },
        "SigoShortcuts.closePalette": record("close"),
        "SigoShortcuts.savePaletteFavorites": record("favorites"),
        "SigoShortcuts.focusTerminalPane": record("focusPane"),
        "SigoComputers.retryComputer": record("retry"),
        "SigoWebSurface.openTab": (...args: unknown[]) => {
          calls.push(["tab", args]);
        },
        "SigoFiles.openInFinder": record("finder"),
      },
    },
  });
  await app.waitFor("id:command-palette-input");
  const named = (name: string) => calls.filter(([call]) => call === name).map(([, arg]) => arg);
  const choose = async (action: string) => {
    await app.keyboard.press("cmd+k");
    await app.waitFor("id:command-palette-actions");
    await app.press(`id:palette-action-${action}`);
  };
  return { app, calls, named, choose };
}

const rowOf = (id: string) => {
  const row = ROW_ACTIONS_PROJECTION.groups[0]?.rows.find((entry) => entry.id === id);
  if (!row) throw new Error(`no row ${id}`);
  return row;
};
const none = loadPaletteFavorites("");
const MINI = { environmentId: "env-mini", coreId: "core-mini" };

/** This computer with its one Space. */
function here() {
  const slice = makeFixtureSidebarSpaces();
  const [computer] = slice.computers;
  const [space] = computer?.spaces ?? [];
  if (!computer || !space) throw new Error("the fixture has a Space on this computer");
  return { slice, computer, space };
}

/** `sp-mini` on another computer, in `folder`. */
function mini(
  folder: string,
  over: Partial<SidebarSpacesSliceVm["computers"][number]> = {},
): SidebarSpacesSliceVm {
  const { slice, computer, space } = here();
  const environmentId = "env-mini";
  const moved = {
    ...space,
    environmentId,
    coreId: "core-mini",
    spaceId: "sp-mini",
    folder,
    checkoutPath: null,
    branch: null,
  };
  return {
    ...slice,
    computers: [{ ...computer, environmentId, isSelf: false, spaces: [moved], ...over }],
  };
}
const idsFor = (id: string, spaces?: SidebarSpacesSliceVm) =>
  actionsForPaletteRow(rowOf(id), none, [], spaces).map((action) => action.id);

test("each kind of row lists only what can be done with it", () => {
  expect(idsFor("terminal:t2", makeFixtureSidebarSpaces())).toEqual([
    "terminal.open",
    "terminal.open-right",
    "terminal.rename",
    "terminal.copy-id",
    "terminal.close",
    "item.favorite",
  ]);
  // No pane shows it, so there is nothing to rename in place or to close.
  expect(idsFor("terminal:t9", makeFixtureSidebarSpaces())).toEqual([
    "terminal.open",
    "terminal.open-right",
    "terminal.copy-id",
    "item.favorite",
  ]);
  expect(idsFor("command:new-space")).toEqual(["command.run", "item.favorite"]);
  expect(idsFor("computer:env-mini")).toEqual(["item.open"]);
  expect(idsFor("tab:tb-2")).toEqual(["item.open"]);
  expect(idsFor("project:pr-1")).toEqual(["item.open"]);
  expect(idsFor("bot-conversation:iris")).toEqual(["item.open"]);
  expect(
    actionsForPaletteRow({ ...rowOf("command:new-space"), disabled: true }, none, []).map(
      ({ id }) => id,
    ),
  ).toEqual(["item.favorite"]);
});

test("a Space on another computer keeps Copy path, and loses it without a path", () => {
  expect(idsFor("space:sp-mini", mini("/srv/media"))).toEqual([
    "space.open",
    "space.new-tab",
    "space.rename",
    "space.copy-path",
    "item.favorite",
  ]);
  expect(idsFor("space:sp-mini", mini(" "))).not.toContain("space.copy-path");
  // An offline computer still knows the path, but nothing there can be renamed.
  const offline = idsFor("space:sp-mini", mini("/srv/media", { online: false }));
  expect(offline).toContain("space.copy-path");
  expect(offline).not.toContain("space.rename");
});

test("a Git Space on this computer lists Finder and worktrees", () => {
  const { space } = here();
  const row = {
    ...rowOf("space:sp-mini"),
    environmentId: "local",
    coreId: space.coreId,
    targetId: space.spaceId,
  };
  expect(
    actionsForPaletteRow(row, none, [], makeFixtureSidebarSpaces()).map((action) => action.title),
  ).toEqual([
    "Open",
    "New terminal here",
    "Reveal in Finder",
    "Rename",
    "Copy path",
    "New worktree…",
    "Open worktree…",
    "Add to Favorites",
  ]);
});

test("a Space of a Remote machine lists no worktrees, and an offline one no rename", () => {
  const { slice, computer, space } = here();
  const idsOf = (over: Partial<typeof space>) => {
    const spaces = { ...slice, computers: [{ ...computer, spaces: [{ ...space, ...over }] }] };
    const { environmentId, coreId, spaceId } = space;
    const row = { ...rowOf("space:sp-mini"), environmentId, coreId, targetId: spaceId };
    return actionsForPaletteRow(row, none, [], spaces).map((action) => action.id);
  };
  const remote = idsOf({ isRemoteMachine: true, machineName: "gpu-box" });
  expect(remote).toContain("space.rename");
  expect(remote).not.toContain("space.new-worktree");
  expect(idsOf({ online: false })).not.toContain("space.rename");
});

test("a pane can be closed only when its core is in front", () => {
  const spaces = makeFixtureSidebarSpaces();
  const idsOn = (coreId: string) =>
    actionsForPaletteRow(
      { ...rowOf("terminal:t2"), environmentId: "local", coreId },
      none,
      [],
      spaces,
    ).map((action) => action.id);
  expect(idsOn(spaces.activeCoreId)).toContain("terminal.close");
  expect(idsOn("core-other")).not.toContain("terminal.close");
});

test("a worktree listed under its parent has no row to rename", () => {
  const { slice, computer, space } = here();
  const tree = {
    ...space,
    spaceId: "sp-tree",
    worktree: { ...space.worktree, nested: true },
    parentSpaceId: space.spaceId,
  };
  const nested = { ...slice, computers: [{ ...computer, spaces: [space, tree] }] };
  const row = {
    ...rowOf("space:sp-mini"),
    environmentId: "local",
    coreId: space.coreId,
    targetId: "sp-tree",
  };
  const ids = actionsForPaletteRow(row, none, [], nested).map((action) => action.id);
  expect(ids).toContain("space.copy-path");
  expect(ids).not.toContain("space.rename");
});

test("Space actions act on the chosen Space", async () => {
  const path = await openOn("space:sp-mini");
  await path.choose("space.copy-path");
  expect(path.named("clipboard")).toEqual(["/srv/media"]);
  expect(path.named("layout")).toEqual([]);
  expect(path.named("close").length).toBe(1);

  const terminal = await openOn("space:sp-mini");
  await terminal.choose("space.new-tab");
  expect(terminal.named("layout")).toEqual([
    { type: "createTab", target: MINI, spaceId: "sp-mini" },
  ]);
});

test("renaming a Space goes there, then edits its row in the sidebar", async () => {
  const { app, named, choose } = await openOn("space:sp-mini", {
    connected: true,
    environmentId: "env-mini",
    coreId: "core-mini",
    activeSpaceId: "sp-mini",
  });
  await choose("space.rename");
  expect(named("layout")).toEqual([{ type: "selectSpace", target: MINI, spaceId: "sp-mini" }]);
  // The sidebar hears about the new Space after the answer.
  expect(app.shows("id:sidebar-rename-input")).toBe(false);
  await app.press("id:btn-space-in-front");
  await app.waitFor("id:sidebar-rename-input");
});

test("terminal actions act on the chosen terminal, not on the focused one", async () => {
  const close = await openOn("terminal:t2");
  await close.choose("terminal.close");
  expect(close.named("layout")).toEqual([{ type: "closePane", paneId: "p2", disposition: "keep" }]);

  const copy = await openOn("terminal:t2");
  await copy.choose("terminal.copy-id");
  expect(copy.named("layout")).toEqual([{ type: "copyTerminalId", terminalId: "vps-tokyo/t2" }]);

  const beside = await openOn("terminal:t9");
  await beside.choose("terminal.open-right");
  expect(beside.named("layout")).toEqual([
    { type: "splitPane", direction: "right", terminal: "t9" },
  ]);
});

test("renaming a terminal goes to its pane, then edits the title there", async () => {
  const { app, named, choose } = await openOn("terminal:t2", { focusedPaneId: "p2" });
  await choose("terminal.rename");
  expect(named("layout")).toEqual([
    {
      type: "focusTerminal",
      terminalId: "t2",
    },
  ]);
  expect(app.shows("id:pane-rename-input-p2")).toBe(false);
  await app.press("id:btn-pane-in-front");
  await app.waitFor("id:pane-rename-input-p2");
});

test("Enter on an action runs it once and nothing else", async () => {
  const { app, calls, named } = await openOn("terminal:t2");
  await app.keyboard.press("cmd+k");
  await app.waitFor("id:palette-actions-search");
  await app.type("id:palette-actions-search", "close");
  await app.keyboard.press("Enter");
  expect(named("layout")).toEqual([{ type: "closePane", paneId: "p2", disposition: "keep" }]);
  expect(calls.filter(([name]) => name === "close").length).toBe(1);
});

test("Actions takes the arrow keys, and gives the keyboard back when it closes", async () => {
  const { app, named } = await openOn("terminal:t9");
  await app.keyboard.press("cmd+k");
  await app.waitFor("id:palette-actions-search");
  await app.keyboard.press("Escape");
  expect(app.shows("id:command-palette-actions")).toBe(false);
  expect(named("close")).toEqual([]);
  // The arrows move through the results again: up from the terminal is the one before it.
  await app.keyboard.press("ArrowUp");
  await app.keyboard.press("cmd+k");
  await app.waitFor("id:palette-action-terminal.close");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("Enter");
  expect(named("layout")).toEqual([{ type: "splitPane", direction: "right", terminal: "t2" }]);
});

test("Cmd+Enter on a terminal opens it beside the focused pane", async () => {
  const { app, named } = await openOn("terminal:t9");
  await app.keyboard.press("cmd+enter");
  expect(named("layout")).toEqual([{ type: "splitPane", direction: "right", terminal: "t9" }]);
});

test("opening a computer unfolds its row in the sidebar", async () => {
  const { app, named } = await openOn("computer:env-mini");
  const space = "id:sidebar-row-space:env-mini:core-mini:sp-mini";
  expect(app.shows(space)).toBe(false);
  await app.press("id:palette-row-computer:env-mini");
  await app.waitFor(space);
  expect(named("close").length).toBe(1);
  expect(named("retry")).toEqual([]);
});

test("a Project opens its page, and a conversation opens the tab the sidebar has for its Bot", async () => {
  const project = await openOn("project:pr-1");
  await project.app.press("id:palette-row-project:pr-1");
  expect(project.named("tab")).toEqual([
    ["palette-project-pr-1", "/sigo-team/projects/signal-routing-0123456789ab", "Signal routing"],
  ]);
  expect(project.named("close").length).toBe(1);

  const conversation = await openOn("bot-conversation:iris");
  await conversation.app.press("id:palette-row-bot-conversation:iris");
  expect(conversation.named("tab")).toEqual([["bot:iris", "/computers/local/bots/iris", "Iris"]]);
});
