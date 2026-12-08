import { expect, test } from "vitest";

import { parseKeyboardPreferencesBackup } from "./binding-schema.ts";

const backup = {
  version: 3,
  host: "desktop",
  platform: "macos",
  autoCopy: true,
  optionMode: "rightAlt",
  bindings: [
    {
      action: "future-action",
      kind: "bind",
      scope: "terminal",
      trigger: { kind: "physical", code: "KeyY", modifiers: ["Control", "Shift"] },
    },
  ],
};

test("v3 备份保留完整结构和未知动作供本机预览", () => {
  expect(parseKeyboardPreferencesBackup(JSON.stringify(backup))).toEqual({
    status: "ready",
    value: backup,
  });
});

test("文件先校验 UTF-8 大小、版本和条目数", () => {
  expect(parseKeyboardPreferencesBackup("😀".repeat(8193))).toEqual({ status: "size" });
  expect(parseKeyboardPreferencesBackup(JSON.stringify({ version: 4, bindings: [] }))).toEqual({
    status: "version",
  });
  expect(
    parseKeyboardPreferencesBackup(
      JSON.stringify({ ...backup, bindings: Array.from({ length: 65 }) }),
    ),
  ).toEqual({ status: "entries" });
});

test("备份拒绝重复动作、任意额外内容及设备退出校准", () => {
  for (const invalid of [
    { ...backup, bindings: [...backup.bindings, ...backup.bindings] },
    { ...backup, token: "合成凭据" },
    { ...backup, host: "web", terminalExit: "F12" },
    { ...backup, bindings: [{ ...backup.bindings[0], command: "合成命令" }] },
    { ...backup, bindings: [{ ...backup.bindings[0], kind: "other" }] },
  ]) {
    expect(parseKeyboardPreferencesBackup(JSON.stringify(invalid))).toEqual({ status: "invalid" });
  }
});
