import {
  rankPaletteItems,
  type ItemAction,
  type PaletteItem,
  type PaletteResult,
} from "@sigo/commands";
import { describe, expect, it } from "vitest";

import { panelActions } from "./palette-panel-actions.ts";
import type { PresentedAction } from "./use-action-presentation.ts";

const favorite: ItemAction = {
  id: "favorite:add",
  title: "Add to Favorites",
  bindings: { macos: [], windows: [], linux: [] },
  availability: { available: true },
};

function result(ref: PaletteItem["ref"], unavailable?: string): PaletteResult {
  const [ranked] = rankPaletteItems(
    [
      {
        ref,
        title: "Add phone",
        searchTerms: [],
        primaryCommand: "add-phone",
        enterable: false,
        ...(unavailable && { accessories: { unavailable } }),
      },
    ],
    { query: "", now: 0, isOwnerAuthorized: () => true },
  );
  if (!ranked) throw new Error("The item did not rank");
  return ranked;
}

const addPhone: PresentedAction = {
  id: "add-phone",
  label: "Add phone",
  scope: "Workbench",
  target: "This computer",
  condition: "",
  unavailable: undefined,
  bindings: [],
  mode: undefined,
  local: false,
  searchText: "Add phone",
};

describe("action panel rows", () => {
  it("heads a Command row's panel with that Command under its own title, never `Run`", () => {
    const rows = panelActions(
      result({ kind: "command", commandId: "add-phone" }),
      [favorite],
      addPhone,
    );
    expect(rows.map(({ title }) => title)).toEqual(["Add phone", "Add to Favorites"]);
    expect(rows[0]?.bindings.macos).toEqual(["Enter"]);
  });

  it("keeps the row's unavailable reason on the Command", () => {
    const [first] = panelActions(
      result({ kind: "command", commandId: "add-phone" }, "No local computer"),
      [],
      addPhone,
    );
    expect(first?.availability).toEqual({ available: false, reason: "No local computer" });
  });

  it("lists only the item Commands for other rows", () => {
    expect(
      panelActions(result({ kind: "workspace", workspaceId: "ws-1" }), [favorite], undefined),
    ).toEqual([favorite]);
  });
});
