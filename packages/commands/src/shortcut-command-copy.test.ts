import { describe, expect, test } from "vitest";

import {
  desktopMenuOf,
  rightPanelCommandTitle,
  SHORTCUT_COMMAND_COPY,
  sidebarCommandTitle,
} from "./index.ts";

describe("shortcut command presentation copy", () => {
  test("toggle-right-panel has workbench copy, View menu placement, and contextual titles for all profiles", () => {
    expect(SHORTCUT_COMMAND_COPY["toggle-right-panel"]).toEqual([
      "Toggle right panel",
      "Current workbench",
      "Requires a view with a right panel",
    ]);
    expect(desktopMenuOf("toggle-right-panel")).toBe("view");

    expect(rightPanelCommandTitle("files", false)).toBe("Show files");
    expect(rightPanelCommandTitle("files", true)).toBe("Hide files");
    expect(rightPanelCommandTitle("bot-home", false)).toBe("Show Bot home");
    expect(rightPanelCommandTitle("bot-home", true)).toBe("Hide Bot home");
    expect(rightPanelCommandTitle("none", false)).toBe("Toggle right panel");
    expect(rightPanelCommandTitle("none", true)).toBe("Toggle right panel");
  });

  test("toggle-files targets the active Space and stays in the View menu alongside toggle-sidebar", () => {
    expect(SHORTCUT_COMMAND_COPY["toggle-files"]).toEqual([
      "Files",
      "Current Space",
      "Requires an active Space",
    ]);
    expect(desktopMenuOf("toggle-files")).toBe("view");
    expect(desktopMenuOf("toggle-sidebar")).toBe("view");
    expect(sidebarCommandTitle(false)).toBe("Collapse sidebar");
    expect(sidebarCommandTitle(true)).toBe("Expand sidebar");
  });

  test("changes and Scratch have commands of their own", () => {
    expect(SHORTCUT_COMMAND_COPY["show-changes"]).toEqual([
      "Show changes",
      "Current Space",
      "Requires a folder with changes to show",
    ]);
    expect(SHORTCUT_COMMAND_COPY["open-scratch-as-pane"]).toEqual([
      "Open Scratch as pane",
      "Current Space",
      "Requires an open Scratch",
    ]);
  });
});
