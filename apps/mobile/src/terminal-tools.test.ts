import { describe, expect, test } from "vitest";

import { terminalToolInfo, terminalToolOptions } from "./terminal-tools.ts";

describe("Terminal More menu (IOSTerminal)", () => {
  test("keeps only Copy and Back to Projects while connecting", () => {
    expect(
      terminalToolOptions({
        canRead: false,
        canToggleHistory: false,
        historyOn: false,
        canGoSpaces: true,
      }),
    ).toEqual([
      { value: "copy", label: "Copy terminal link" },
      { value: "spaces", label: "Back to Projects" },
    ]);
  });

  test("includes read screen text and history while observing, switching to pan when history is on", () => {
    expect(
      terminalToolOptions({
        canRead: true,
        canToggleHistory: true,
        historyOn: false,
        canGoSpaces: false,
      }),
    ).toEqual([
      { value: "read", label: "Read screen text" },
      { value: "history", label: "Scroll terminal history" },
      { value: "copy", label: "Copy terminal link" },
    ]);
    expect(
      terminalToolOptions({
        canRead: true,
        canToggleHistory: true,
        historyOn: true,
        canGoSpaces: false,
      }).find(({ value }) => value === "history")?.label,
    ).toBe("Pan current view");
  });

  test("always shows terminal address and core, and labels working directory when known", () => {
    expect(
      terminalToolInfo({ address: "t1", coreId: "core-1", folder: undefined, computer: undefined }),
    ).toBe("Terminal t1 · core core-1");
    expect(
      terminalToolInfo({
        address: "t1",
        coreId: "core-1",
        folder: "sigo",
        computer: "MacBook Pro",
      }),
    ).toBe("Terminal t1 · core core-1\nWorking directory sigo · MacBook Pro");
  });
});
