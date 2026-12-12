import { describe, expect, it } from "vitest";

import { itemRefKey } from "./item-ref.ts";
import { authorizeOwners } from "./owner.ts";
import type { PaletteItem } from "./palette-item.ts";
import { rankPaletteItems } from "./palette-results.ts";
import { mergePaletteItems, paletteSelection } from "./palette-sources.ts";

const NOW = Date.UTC(2026, 11, 13);
const everyone = authorizeOwners({ environmentIds: [], workspaceIds: ["ws-1", "ws-2"] });

function task(workspaceId: string, taskId: string, title: string, subtitle?: string): PaletteItem {
  return {
    ref: { kind: "task", workspaceId, taskId },
    title,
    ...(subtitle !== undefined && { subtitle }),
    searchTerms: [],
    primaryCommand: "open-task",
    enterable: false,
  };
}

describe("mergePaletteItems", () => {
  it("shows a Task found locally and remotely once, keeping the local item", () => {
    const local = task("ws-1", "t1", "PAY-1 Checkout", "Payments · In progress");
    const merged = mergePaletteItems(
      [local],
      [task("ws-1", "t1", "PAY-1 Checkout", "Payments"), task("ws-2", "t1", "OPS-1 Checkout")],
    );
    expect(merged).toEqual([local, task("ws-2", "t1", "OPS-1 Checkout")]);
  });

  it("ranks a late exact remote match above a local fuzzy match", () => {
    const local = task("ws-1", "t1", "PAY-1 Calendar heatmap export");
    const remote = task("ws-2", "t9", "OPS-9 chex");
    const results = rankPaletteItems(mergePaletteItems([local], [remote]), {
      query: "chex",
      now: NOW,
      isOwnerAuthorized: everyone,
    });
    expect(results.map(({ id }) => id)).toEqual([itemRefKey(remote.ref), itemRefKey(local.ref)]);
  });
});

describe("paletteSelection", () => {
  const a = itemRefKey({ kind: "task", workspaceId: "ws-1", taskId: "a" });
  const b = itemRefKey({ kind: "task", workspaceId: "ws-1", taskId: "b" });
  const c = itemRefKey({ kind: "task", workspaceId: "ws-2", taskId: "c" });

  it("follows the first result until the user picks a row", () => {
    expect(paletteSelection([a, b], { fallback: a })).toBe(a);
    // Remote results arrive and reorder: the default follows the new first row.
    expect(paletteSelection([c, a, b], { fallback: c })).toBe(c);
  });

  it("keeps the picked row by its full item reference when results reorder", () => {
    expect(paletteSelection([c, a, b], { picked: b, fallback: c })).toBe(b);
  });

  it("selects nothing when the picked row leaves, instead of moving to another row", () => {
    expect(paletteSelection([a, c], { picked: b, fallback: a })).toBeUndefined();
  });

  it("selects nothing without a fallback", () => {
    expect(paletteSelection([], {})).toBeUndefined();
  });
});
