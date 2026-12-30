import { describe, expect, test } from "vitest";

import { terminalToolOptions } from "./terminal-tools.ts";

describe("Terminal More menu (IOSTerminal)", () => {
  test("keeps ID and link copy actions while the frame loads", () => {
    expect(
      terminalToolOptions({
        canRead: false,
        canToggleHistory: false,
        historyOn: false,
        terminalId: "t1",
      }),
    ).toEqual([
      { value: "copy", label: "Copy link", icon: "link-outline" },
      { value: "copy-id", label: "Copy ID for an agent", detail: "t1", icon: "copy-outline" },
    ]);
  });

  test("includes read screen text and history while observing, switching to pan when history is on", () => {
    expect(
      terminalToolOptions({
        canRead: true,
        canToggleHistory: true,
        historyOn: false,
        terminalId: "vps/t3",
      }),
    ).toEqual([
      { value: "read", label: "Read screen text" },
      { value: "history", label: "Scroll terminal history" },
      { value: "copy", label: "Copy link", icon: "link-outline", separatorBefore: true },
      { value: "copy-id", label: "Copy ID for an agent", detail: "vps/t3", icon: "copy-outline" },
    ]);
    expect(
      terminalToolOptions({
        canRead: true,
        canToggleHistory: true,
        historyOn: true,
        terminalId: "t1",
      }).find(({ value }) => value === "history")?.label,
    ).toBe("Pan current view");
  });

  test("keeps link copy available while the machine for a terminal is unresolved", () => {
    expect(
      terminalToolOptions({
        canRead: false,
        canToggleHistory: false,
        historyOn: false,
      }),
    ).toEqual([{ value: "copy", label: "Copy link", icon: "link-outline" }]);
  });
});
