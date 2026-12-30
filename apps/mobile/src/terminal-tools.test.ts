import { ChatSettingSchema, createProto } from "@sigo/daemon-protocol";
import { describe, expect, test } from "vitest";

import { chatSettingsSummary, terminalToolOptions } from "./terminal-tools.ts";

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

  test("summarizes model and effort for the Model and limits menu subtitle", () => {
    const setting = (id: string, value: string, waiting = "") =>
      createProto(ChatSettingSchema, { id, name: id, value, waiting });
    expect(chatSettingsSummary([setting("model", "Opus 5.6"), setting("effort", "High")])).toBe(
      "Opus 5.6 \u00b7 High",
    );
    expect(
      chatSettingsSummary([setting("model", "Opus 5.6"), setting("effort", "High", "Medium")]),
    ).toBe("Opus 5.6 \u00b7 Medium");
    expect(chatSettingsSummary([setting("model", "Opus 5.6"), setting("effort", "")])).toBe(
      "Opus 5.6",
    );
    expect(chatSettingsSummary([setting("model", ""), setting("effort", "")])).toBeUndefined();
  });
});
