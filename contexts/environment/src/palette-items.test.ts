import { describe, expect, it } from "vitest";

import { computerPaletteItems, OPEN_COMPUTER_COMMAND } from "./contract.ts";

describe("Computer Palette items (SIGO-739)", () => {
  it("lists computers by name, finds this computer by that name too, and marks offline ones", () => {
    const items = computerPaletteItems([
      { environmentId: "env-local", name: "MacBook", local: true, offline: false },
      { environmentId: "env-studio", name: "Studio", local: false, offline: true },
      { environmentId: "env-cloud", name: "Build box", local: false, offline: false },
    ]);
    expect(items).toEqual([
      {
        ref: { kind: "computer", environmentId: "env-local" },
        title: "MacBook",
        subtitle: "This computer",
        searchTerms: ["This computer"],
        primaryCommand: OPEN_COMPUTER_COMMAND,
        enterable: false,
      },
      {
        ref: { kind: "computer", environmentId: "env-studio" },
        title: "Studio",
        subtitle: "Offline",
        accessories: { offline: true },
        searchTerms: [],
        primaryCommand: OPEN_COMPUTER_COMMAND,
        enterable: false,
      },
      {
        ref: { kind: "computer", environmentId: "env-cloud" },
        title: "Build box",
        searchTerms: [],
        primaryCommand: OPEN_COMPUTER_COMMAND,
        enterable: false,
      },
    ]);
  });
});
