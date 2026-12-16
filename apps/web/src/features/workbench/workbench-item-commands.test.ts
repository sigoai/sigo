import {
  alternateOpenAction,
  itemActions,
  runCommand,
  type ItemRef,
  type PaletteItem,
} from "@sigo/commands";
import { describe, expect, test } from "vitest";

import {
  WORKBENCH_COMMANDS,
  type PaletteItemHandlers,
  type WorkbenchCommandContext,
} from "./workbench-commands.ts";

// Item Commands of the Workbench registry (SIGO-741): the action panel rows and the alternate open on terminals.

const terminal: PaletteItem = {
  ref: { kind: "terminal", environmentId: "env-a", coreId: "core-1", address: "w1:p2" },
  title: "claude",
  searchTerms: [],
  primaryCommand: "open-terminal",
  alternateCommand: "open-terminal-right-pane",
  enterable: false,
};

function setup(beside: PaletteItemHandlers["splitBeside"], favorites = new Set<string>()) {
  const calls: string[] = [];
  const items: PaletteItemHandlers = {
    openSpace: () => void calls.push("space"),
    openTerminal: (ref) => void calls.push(`open ${ref.address}`),
    openBot: () => void calls.push("bot"),
    openLabelTasks: () => undefined,
    openTask: () => false,
    taskOpenable: () => false,
    openBotConversation: (ref) => void calls.push(`conversation ${ref.botId}`),
    openWorkspace: (ref) => void calls.push(`workspace ${ref.workspaceId}`),
    openProject: (ref) => void calls.push(`project ${ref.projectId}`),
    openDocument: (ref) => void calls.push(`document ${ref.documentId}`),
    openComputer: (ref) => void calls.push(`computer ${ref.environmentId}`),
    openSettingsPage: (ref) => void calls.push(`settings ${ref.pageId}`),
    splitBeside: beside,
    openBeside: (ref) => void calls.push(`beside ${ref.address}`),
    isFavorite: (ref) => favorites.has(ref.kind),
    toggleFavorite: (ref) => void calls.push(`favorite ${ref.kind}`),
  };
  const context: WorkbenchCommandContext = {
    platform: "macos",
    handler: () => undefined,
    localComputer: false,
    botsHidden: false,
    items,
  };
  return { calls, context };
}

describe("Workbench item Commands", () => {
  test("a terminal's action panel lists Open, Open in right pane, and Add to Favorites with their chords", () => {
    const { context } = setup({ environmentId: "env-a", coreId: "core-1" });
    const actions = itemActions(WORKBENCH_COMMANDS, context, terminal);
    expect(actions.map(({ title, bindings }) => [title, bindings.macos, bindings.linux])).toEqual([
      ["Open", ["Enter"], ["Enter"]],
      ["Open in right pane", ["Meta+Enter"], ["Ctrl+Enter"]],
      ["Add to Favorites", ["Meta+Shift+f"], ["Ctrl+Shift+f"]],
    ]);
  });

  test("a Favorite reads Remove from Favorites", () => {
    const { context } = setup(undefined, new Set(["terminal"]));
    expect(itemActions(WORKBENCH_COMMANDS, context, terminal).map(({ title }) => title)).toEqual([
      "Open",
      "Remove from Favorites",
    ]);
  });

  test.each([
    ["no focused pane", undefined, "No focused pane to open beside"],
    [
      "another computer",
      { environmentId: "env-b", coreId: "core-1" },
      "Terminal is on another computer",
    ],
    ["another core", { environmentId: "env-a", coreId: "core-2" }, "Terminal is on another core"],
  ])(
    "a terminal on %s has no alternate open, and running it opens nothing",
    (_, beside, reason) => {
      const { calls, context } = setup(beside);
      expect(alternateOpenAction(WORKBENCH_COMMANDS, context, terminal)).toBeUndefined();
      expect(
        runCommand(WORKBENCH_COMMANDS, "open-terminal-right-pane", context, terminal.ref),
      ).toEqual({ status: "unavailable", reason });
      expect(calls).toEqual([]);
    },
  );

  test("a terminal on the focused pane's core opens beside it", () => {
    const { calls, context } = setup({ environmentId: "env-a", coreId: "core-1" });
    expect(alternateOpenAction(WORKBENCH_COMMANDS, context, terminal)?.title).toBe(
      "Open in right pane",
    );
    expect(
      runCommand(WORKBENCH_COMMANDS, "open-terminal-right-pane", context, terminal.ref),
    ).toEqual({ status: "executed" });
    expect(calls).toEqual(["beside w1:p2"]);
  });

  test("item Commands are unavailable outside the Command palette and stay out of the Commands list", () => {
    const { context } = setup(undefined);
    const { items: _, ...outside } = context;
    expect(runCommand(WORKBENCH_COMMANDS, "open-terminal", outside, terminal.ref)).toEqual({
      status: "unavailable",
      reason: "Available in the Command palette",
    });
    expect(WORKBENCH_COMMANDS.forSubject(undefined).map(({ id }) => id)).not.toContain(
      "open-terminal",
    );
  });

  test.each<[string, ItemRef, string]>([
    [
      "open-bot-conversation",
      { kind: "bot-conversation", environmentId: "env-a", botId: "bot-ava" },
      "conversation bot-ava",
    ],
    ["open-workspace", { kind: "workspace", workspaceId: "ws-pay" }, "workspace ws-pay"],
    ["open-project", { kind: "project", workspaceId: "ws-pay", projectId: "p-1" }, "project p-1"],
    [
      "open-document",
      { kind: "document", workspaceId: "ws-pay", documentId: "d-1" },
      "document d-1",
    ],
    ["open-computer", { kind: "computer", environmentId: "env-b" }, "computer env-b"],
    ["open-settings-page", { kind: "settings-page", pageId: "keyboard" }, "settings keyboard"],
  ])("%s opens its item, listed first in the action panel (SIGO-739)", (id, ref, call) => {
    const { calls, context } = setup(undefined);
    const item: PaletteItem = {
      ref,
      title: "x",
      searchTerms: [],
      primaryCommand: id,
      enterable: false,
    };
    expect(itemActions(WORKBENCH_COMMANDS, context, item).map(({ title }) => title)).toEqual([
      "Open",
      "Add to Favorites",
    ]);
    expect(runCommand(WORKBENCH_COMMANDS, id, context, ref)).toEqual({ status: "executed" });
    expect(calls).toEqual([call]);
  });
});
