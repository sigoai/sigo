import { parseKeyboardPreferencesBackup, type ShortcutOverride } from "@sigo/keymap";
import { afterEach, expect, test, vi } from "vitest";

import { createShortcutConfiguration } from "../workbench/shortcut-configuration.ts";
import { createKeyboardPreferencesBackup, inspectKeyboardBackup } from "./keyboard-backup-plan.ts";
import { inspectShortcutOverrides } from "./shortcut-edit-plan.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

test("预览以当前桌面布局保护整页缩放，并呈现未知动作和可解决冲突", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh) Chrome/150");
  const configuration = createShortcutConfiguration(true, [], [], new Map([["Equal", "="]]));
  const file = parseKeyboardPreferencesBackup(
    JSON.stringify({
      version: 3,
      host: "web",
      platform: "linux",
      autoCopy: true,
      bindings: [
        {
          action: "new-space",
          kind: "bind",
          scope: "workbench",
          trigger: { kind: "physical", code: "Equal", modifiers: ["Meta", "Shift"] },
        },
        { action: "future-action", kind: "unbound", scope: "terminal" },
        {
          action: "toggle-sidebar",
          kind: "bind",
          scope: "terminal",
          trigger: { kind: "physical", code: "KeyY", modifiers: ["Control", "Shift"] },
        },
        {
          action: "terminal-search",
          kind: "bind",
          scope: "terminal",
          trigger: { kind: "physical", code: "KeyY", modifiers: ["Control", "Shift"] },
        },
      ],
    }),
  );
  if (file.status !== "ready") throw new Error("测试文件必须是合法备份");

  const preview = inspectKeyboardBackup(configuration, file.value, new Set(), new Set());
  expect(preview.canApply).toBe(false);
  expect(preview.rows.map(({ excluded, issue }) => [excluded, issue])).toEqual([
    [true, "host-reservation-unknown"],
    [true, "unknown-action"],
    [false, "conflict"],
    [false, "conflict"],
  ]);
  const resolved = inspectKeyboardBackup(
    configuration,
    file.value,
    new Set(["terminal-search"]),
    new Set(),
  );
  expect(resolved.canApply).toBe(true);
  expect(resolved.fields).toEqual({ autoCopy: true, bindings: [file.value.bindings[2]] });
});

test("源文件里的同意不能代替当前设备明确确认程序输入", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (X11; Linux x86_64) Chrome/150",
  );
  const configuration = createShortcutConfiguration(false, ["toggle-sidebar"], []);
  const localBinding: ShortcutOverride = {
    action: "toggle-sidebar",
    kind: "bind",
    scope: "terminal",
    trigger: { kind: "character", key: "a", modifiers: [] },
    allowProgramInput: true,
  };
  const backup = createKeyboardPreferencesBackup({
    version: 3,
    host: "desktop",
    platform: "macos",
    autoCopy: false,
    bindings: [localBinding],
  });
  expect(backup.optionMode).toBe("native");
  expect(backup.bindings[0]).not.toHaveProperty("allowProgramInput");
  const editedBackup = { ...backup, bindings: [localBinding] };
  const unconfirmed = inspectKeyboardBackup(configuration, editedBackup, new Set(), new Set());
  expect(unconfirmed.rows[0]?.issue).toBe("confirm-program-input");
  expect(unconfirmed.canApply).toBe(false);

  const confirmed = inspectKeyboardBackup(
    configuration,
    editedBackup,
    new Set(),
    new Set(["toggle-sidebar"]),
  );
  expect(confirmed.canApply).toBe(true);
  expect(confirmed.fields).toEqual({ autoCopy: false, bindings: [localBinding] });
});

test("单项恢复先验证原来的默认键与其余自定义绑定的冲突", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
  const configuration = createShortcutConfiguration(
    true,
    [],
    [
      { action: "toggle-sidebar", scope: "terminal", kind: "unbound" },
      {
        action: "terminal-search",
        kind: "bind",
        scope: "terminal",
        trigger: { kind: "character", key: "b", modifiers: ["Meta"] },
      },
    ],
  );
  const remaining = configuration.overrides.filter(({ action }) => action !== "toggle-sidebar");
  const restore = inspectShortcutOverrides(configuration, "toggle-sidebar", remaining);
  expect(restore.conflicts).toEqual(["terminal-search"]);
  expect(configuration.effective.issues.size).toBe(0);
});

test("Web 交给终端的备份不能覆盖已校准退出键，无法识别侧别时保留本机偏好", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
  const configuration = createShortcutConfiguration(false, ["toggle-sidebar"], []);
  const backup = createKeyboardPreferencesBackup({
    version: 3,
    host: "desktop",
    platform: "macos",
    autoCopy: false,
    optionMode: "leftAlt",
    bindings: [
      {
        action: "toggle-sidebar",
        kind: "terminal",
        scope: "terminal",
        triggers: [{ kind: "named", key: "F12", modifiers: ["Control", "Shift"] }],
      },
    ],
  });
  const preview = inspectKeyboardBackup(configuration, backup, new Set(), new Set(), {
    terminalExit: "F12",
    optionSidesAvailable: false,
  });
  expect(preview.rows[0]).toMatchObject({ excluded: true, issue: "terminal-exit-reserved" });
  expect(preview.optionUnavailable).toBe(true);
  expect(preview.fields).toEqual({ autoCopy: false, bindings: [] });
});

test("Windows 导入标出 Shift 字符与标签默认键的潜在重叠，普通有效解析保持原样", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0)");
  const binding = {
    action: "toggle-sidebar",
    kind: "bind",
    scope: "terminal",
    trigger: { kind: "character", key: "@", modifiers: ["Control", "Shift"] },
  } as const;
  const overrides = [
    { ...binding, trigger: { ...binding.trigger, modifiers: [...binding.trigger.modifiers] } },
  ];
  const configuration = createShortcutConfiguration(
    true,
    [],
    overrides,
    new Map([["Digit2", "2"]]),
  );
  const backup = createKeyboardPreferencesBackup({
    version: 3,
    host: "desktop",
    platform: "windows",
    autoCopy: false,
    bindings: overrides,
  });
  const preview = inspectKeyboardBackup(configuration, backup, new Set(), new Set());
  expect(preview.rows[0]).toMatchObject({
    issue: "possible-conflict",
    conflicts: ["select-tab-2"],
  });
  expect(preview.canApply).toBe(false);
  expect(configuration.effective.issues.size).toBe(0);
});

test.each([
  [")", "font-reset", "Semicolon"],
  ["_", "font-decrease", "Digit1"],
] as const)("Linux 导入标出 %s 的字号冲突及整页缩放的潜在重叠", (symbol, fontAction, physical) => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
  const configuration = createShortcutConfiguration(
    true,
    [],
    [],
    new Map([
      ["Digit0", "0"],
      ["Minus", "-"],
      ["Semicolon", ";"],
      ["Digit1", "1"],
    ]),
  );
  const preview = inspectKeyboardBackup(
    configuration,
    {
      version: 3,
      host: "desktop",
      platform: "linux",
      autoCopy: false,
      bindings: [
        {
          action: "toggle-sidebar",
          kind: "bind",
          scope: "terminal",
          trigger: { kind: "character", key: symbol, modifiers: ["Control", "Shift"] },
        },
        {
          action: "new-space",
          kind: "bind",
          scope: "workbench",
          trigger: { kind: "physical", code: physical, modifiers: ["Control", "Shift"] },
        },
      ],
    },
    new Set(),
    new Set(),
  );
  expect(preview.rows[0]).toMatchObject({ issue: "possible-conflict", conflicts: [fontAction] });
  expect(preview.rows[1]).toMatchObject({ excluded: true, issue: "host-reservation-unknown" });
  expect(preview.canApply).toBe(false);
});

test("字符备份用 QWERTZ 布局同一底键规则发现字号冲突", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
  const configuration = createShortcutConfiguration(
    true,
    [],
    [],
    new Map([
      ["Minus", "ß"],
      ["Slash", "-"],
    ]),
  );
  const preview = inspectKeyboardBackup(
    configuration,
    {
      version: 3,
      host: "desktop",
      platform: "linux",
      autoCopy: false,
      bindings: [
        {
          action: "toggle-sidebar",
          kind: "bind",
          scope: "terminal",
          trigger: { kind: "character", key: "_", modifiers: ["Control", "Shift"] },
        },
      ],
    },
    new Set(),
    new Set(),
  );
  expect(preview.rows[0]).toMatchObject({
    issue: "possible-conflict",
    conflicts: ["font-decrease"],
  });
});

test("只有底键加号时将移位物理备份列为潜在整页缩放占用", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
  const configuration = createShortcutConfiguration(true, [], [], new Map([["BracketRight", "+"]]));
  const preview = inspectKeyboardBackup(
    configuration,
    {
      version: 3,
      host: "desktop",
      platform: "macos",
      autoCopy: false,
      bindings: [
        {
          action: "new-space",
          kind: "bind",
          scope: "workbench",
          trigger: { kind: "physical", code: "BracketRight", modifiers: ["Meta", "Shift"] },
        },
      ],
    },
    new Set(),
    new Set(),
  );
  expect(preview.rows[0]).toMatchObject({ excluded: true, issue: "host-reservation-unknown" });
});
