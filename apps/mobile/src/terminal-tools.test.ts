import { describe, expect, test } from "vitest";

import { terminalToolInfo, terminalToolOptions } from "./terminal-tools.ts";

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
      { value: "copy-id", label: "Copy terminal ID", detail: "t1", icon: "copy-outline" },
      { value: "copy", label: "Copy terminal link", icon: "link-outline" },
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
      {
        value: "copy-id",
        label: "Copy terminal ID",
        detail: "vps/t3",
        icon: "copy-outline",
        separatorBefore: true,
      },
      { value: "copy", label: "Copy terminal link", icon: "link-outline" },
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
    ).toEqual([{ value: "copy", label: "Copy terminal link", icon: "link-outline" }]);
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
