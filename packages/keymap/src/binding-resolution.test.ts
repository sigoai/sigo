import { expect, test } from "vitest";

import {
  explicitlyPassesShortcut,
  keyboardPreferencesSchema,
  matchEffectiveShortcut,
  resolveShortcutBindings,
  TERMINAL_EDIT_SHORTCUTS,
  type ShortcutBindingEnvironment,
  type ShortcutOverride,
  type ShortcutPress,
  type ShortcutTrigger,
} from "./index.ts";

const desktop = {
  host: "desktop",
  platform: "macos",
} as const satisfies ShortcutBindingEnvironment;
const physical: ShortcutOverride = {
  action: "toggle-sidebar",
  scope: "terminal",
  kind: "bind",
  trigger: { kind: "physical", code: "KeyY", modifiers: ["Meta"] },
};
const character: ShortcutOverride = {
  action: "command-palette",
  scope: "terminal",
  kind: "bind",
  trigger: { kind: "character", key: "j", modifiers: ["Meta"] },
};
const actions = ["toggle-sidebar", "command-palette"] as const;
const key: ShortcutPress = {
  key: "y",
  code: "KeyY",
  ctrlKey: false,
  altKey: false,
  metaKey: true,
  shiftKey: false,
};

test.each(["desktop", "web"] as const)("%s 的编辑动作仅在终端匹配并可解除", (host) => {
  const environment = { ...desktop, host };
  const effective = resolveShortcutBindings(environment, TERMINAL_EDIT_SHORTCUTS, []);
  const optionLeft = { ...key, key: "ArrowLeft", code: "ArrowLeft", altKey: true, metaKey: false };
  expect(matchEffectiveShortcut(effective, environment, "terminal", optionLeft, () => true)).toBe(
    "word-left",
  );
  expect(
    matchEffectiveShortcut(effective, environment, "workbench", optionLeft, () => true),
  ).toBeUndefined();
  expect(
    matchEffectiveShortcut(effective, environment, "terminal", optionLeft, () => false),
  ).toBeUndefined();
  const unbound = resolveShortcutBindings(environment, TERMINAL_EDIT_SHORTCUTS, [
    { action: "word-left", scope: "terminal", kind: "unbound" },
  ]);
  expect(
    matchEffectiveShortcut(unbound, environment, "terminal", optionLeft, () => true),
  ).toBeUndefined();
});

test("字符和位置只在有共同作用域且布局重叠时停用，布局改变后保留原配置", () => {
  const before = { ...desktop, layout: new Map([["KeyY", "y"]]) };
  const after = { ...desktop, layout: new Map([["KeyY", "j"]]) };
  const overrides = [physical, character];
  const effective = resolveShortcutBindings(before, actions, overrides);
  expect(matchEffectiveShortcut(effective, before, "terminal", key, () => true)).toBe(
    "toggle-sidebar",
  );
  expect(
    matchEffectiveShortcut(
      effective,
      before,
      "terminal",
      { ...key, code: "KeyJ", key: "J" },
      () => true,
    ),
  ).toBe("command-palette");

  const conflicted = resolveShortcutBindings(after, actions, overrides);
  expect(conflicted.issues.get("toggle-sidebar")).toEqual({
    reason: "conflict",
    conflicts: ["command-palette"],
  });
  expect(conflicted.issues.get("command-palette")).toEqual({
    reason: "conflict",
    conflicts: ["toggle-sidebar"],
  });
  expect(
    matchEffectiveShortcut(conflicted, after, "terminal", { ...key, key: "j" }, () => true),
  ).toBeUndefined();

  const separated = resolveShortcutBindings(after, actions, [
    physical,
    { ...character, scope: "workbench" },
  ]);
  expect(separated.issues.size).toBe(0);
  expect(
    matchEffectiveShortcut(separated, after, "workbench", { ...key, key: "j" }, () => true),
  ).toBe("command-palette");
  expect(
    matchEffectiveShortcut(separated, after, "terminal", { ...key, key: "j" }, () => true),
  ).toBe("toggle-sidebar");
});

test.each([
  { layoutName: "US", quote: '"', digit: "@" },
  { layoutName: "UK", quote: "@", digit: '"' },
])("Windows $layoutName 的 Quote 保持独立，按实际录制判断数字键冲突", ({ quote, digit }) => {
  const layout = new Map([
    ["Digit2", "2"],
    ["Quote", "'"],
  ]);
  const environment = {
    host: "desktop",
    platform: "windows",
    layout,
  } satisfies ShortcutBindingEnvironment;
  const supported = ["select-tab-2", "toggle-sidebar"] as const;
  const trigger = (symbol: string): ShortcutTrigger => ({
    kind: "character",
    key: symbol,
    modifiers: ["Control", "Shift"],
  });
  const custom = (symbol: string): ShortcutOverride => ({
    action: "toggle-sidebar",
    scope: "terminal",
    kind: "bind",
    trigger: trigger(symbol),
    allowProgramInput: true,
  });
  const pass = (symbol: string): ShortcutOverride => ({
    action: "toggle-sidebar",
    scope: "terminal",
    kind: "terminal",
    triggers: [trigger(symbol)],
  });
  const press = { ...key, ctrlKey: true, shiftKey: true, metaKey: false };
  const quotePress = { ...press, key: quote, code: "Quote" };
  const digitPress = { ...press, key: digit, code: "Digit2" };
  const observe = (observed: ShortcutPress) => ({
    action: "toggle-sidebar" as const,
    press: observed,
    layout,
  });

  const separate = resolveShortcutBindings(environment, supported, [custom(quote)]);
  expect(separate.issues.size).toBe(0);
  expect(
    resolveShortcutBindings(environment, supported, [custom(quote)], undefined, observe(quotePress))
      .issues.size,
  ).toBe(0);
  expect(matchEffectiveShortcut(separate, environment, "terminal", quotePress, () => true)).toBe(
    "toggle-sidebar",
  );
  expect(matchEffectiveShortcut(separate, environment, "terminal", digitPress, () => true)).toBe(
    "select-tab-2",
  );

  const overlap = resolveShortcutBindings(environment, supported, [custom(digit)]);
  expect(overlap.issues.size).toBe(0);
  expect(matchEffectiveShortcut(overlap, environment, "terminal", digitPress, () => true)).toBe(
    "toggle-sidebar",
  );
  expect(
    matchEffectiveShortcut(
      overlap,
      environment,
      "terminal",
      digitPress,
      (id) => id === "select-tab-2",
    ),
  ).toBeUndefined();
  expect(
    resolveShortcutBindings(
      environment,
      supported,
      [custom(digit)],
      undefined,
      observe(digitPress),
    ).issues.get("toggle-sidebar"),
  ).toEqual({
    reason: "conflict",
    conflicts: ["select-tab-2"],
  });
  expect(
    resolveShortcutBindings(environment, supported, [custom(digit)], undefined, {
      ...observe(digitPress),
      layout: new Map(layout),
    }).issues.size,
  ).toBe(0);

  const quotePass = resolveShortcutBindings(environment, supported, [pass(quote)]);
  expect(quotePass.issues.size).toBe(0);
  expect(explicitlyPassesShortcut(quotePass, environment, quotePress)).toBe(true);
  expect(explicitlyPassesShortcut(quotePass, environment, digitPress)).toBe(false);
  expect(matchEffectiveShortcut(quotePass, environment, "terminal", digitPress, () => true)).toBe(
    "select-tab-2",
  );

  const digitPass = resolveShortcutBindings(environment, supported, [pass(digit)]);
  expect(
    matchEffectiveShortcut(digitPass, environment, "terminal", digitPress, () => true),
  ).toBeUndefined();
  expect(
    matchEffectiveShortcut(
      digitPass,
      environment,
      "terminal",
      { ...digitPress, key: "2" },
      () => true,
    ),
  ).toBe("select-tab-2");
  expect(
    resolveShortcutBindings(
      environment,
      supported,
      [pass(digit)],
      undefined,
      observe(digitPress),
    ).issues.get("select-tab-2"),
  ).toEqual({
    reason: "conflict",
    conflicts: ["toggle-sidebar"],
  });
});

test("终端 Ctrl 字母需主动确认，而组字和 AltGr 始终优先", () => {
  const environment = { host: "desktop", platform: "linux" } as const;
  const binding: ShortcutOverride = {
    action: "toggle-sidebar",
    kind: "bind",
    scope: "terminal",
    trigger: { kind: "character", key: "b", modifiers: ["Control"] },
  };
  expect(
    resolveShortcutBindings(environment, ["toggle-sidebar"], [binding]).issues.get("toggle-sidebar")
      ?.reason,
  ).toBe("confirm-program-input");
  const confirmed = resolveShortcutBindings(
    environment,
    ["toggle-sidebar"],
    [{ ...binding, allowProgramInput: true }],
  );
  const press = { ...key, key: "b", code: "KeyB", ctrlKey: true, metaKey: false };
  expect(matchEffectiveShortcut(confirmed, environment, "terminal", press, () => true)).toBe(
    "toggle-sidebar",
  );
  expect(
    matchEffectiveShortcut(
      confirmed,
      environment,
      "terminal",
      { ...press, isComposing: true },
      () => true,
    ),
  ).toBeUndefined();
  expect(
    matchEffectiveShortcut(
      confirmed,
      environment,
      "terminal",
      { ...press, altGraph: true },
      () => true,
    ),
  ).toBeUndefined();
  expect(
    matchEffectiveShortcut(confirmed, environment, "terminal", press, () => false),
  ).toBeUndefined();
});

test("宿主优先组合和校准候选不会成为可用的 Web 绑定", () => {
  const environment = { host: "web", platform: "linux", browser: "chromium" } as const;
  const modifiers = ["Control", "Shift"] as const;
  const binding = (key: string, kind: "named" | "character"): ShortcutOverride => ({
    action: "toggle-sidebar",
    scope: "terminal",
    kind: "bind",
    trigger: { key, kind, modifiers: [...modifiers] },
    allowProgramInput: true,
  });
  for (const entry of [
    binding("F9", "named"),
    binding("F12", "named"),
    binding("p", "character"),
    binding("v", "character"),
  ])
    expect(
      resolveShortcutBindings(environment, ["toggle-sidebar"], [entry]).issues.get(entry.action)
        ?.reason,
    ).toBe("host-reserved");
});

test("AZERTY 和 QWERTZ 配置保留字符与位置，Shift 明确，未知布局保守停用", () => {
  const environment = { host: "web", platform: "linux" } as const;
  const configured = (
    kind: "character" | "physical",
    value: string,
    action: (typeof actions)[number],
  ): ShortcutOverride => ({
    action,
    scope: "terminal",
    kind: "bind",
    trigger:
      kind === "character"
        ? { kind, key: value, modifiers: ["Control", "Shift"] }
        : { kind, code: value, modifiers: ["Control", "Shift"] },
  });
  for (const [characterKey, physicalCode, characterCode] of [
    ["a", "KeyA", "KeyQ"],
    ["z", "KeyZ", "KeyY"],
  ] as const) {
    const overrides = [
      configured("character", characterKey, "command-palette"),
      configured("physical", physicalCode, "toggle-sidebar"),
    ];
    const known = {
      ...environment,
      layout: new Map([
        [physicalCode, characterKey === "a" ? "q" : "y"],
        [characterCode, characterKey],
      ]),
    };
    const effective = resolveShortcutBindings(known, actions, overrides);
    const press = {
      ...key,
      key: characterKey.toUpperCase(),
      code: characterCode,
      metaKey: false,
      ctrlKey: true,
      shiftKey: true,
    };
    expect(matchEffectiveShortcut(effective, known, "terminal", press, () => true)).toBe(
      "command-palette",
    );
    expect(
      matchEffectiveShortcut(
        effective,
        known,
        "terminal",
        { ...press, code: physicalCode, key: characterKey === "a" ? "Q" : "Y" },
        () => true,
      ),
    ).toBe("toggle-sidebar");
    for (const different of [
      { ...press, key: "Unidentified" },
      { ...press, shiftKey: false },
      { ...press, altGraph: true },
    ])
      expect(
        matchEffectiveShortcut(effective, known, "terminal", different, () => true),
      ).toBeUndefined();
    const unknown = resolveShortcutBindings(environment, actions, overrides);
    expect(
      matchEffectiveShortcut(unknown, environment, "terminal", press, () => true),
    ).toBeUndefined();
  }
});

test("无修饰布局映射无法排除 Option 产字和位置组合重叠", () => {
  const environment = { ...desktop, layout: new Map([["KeyD", "d"]]) };
  const overrides: ShortcutOverride[] = [
    {
      ...physical,
      trigger: { kind: "physical", code: "KeyD", modifiers: ["Alt"] },
      allowProgramInput: true,
    },
    {
      ...character,
      trigger: { kind: "character", key: "∂", modifiers: ["Alt"] },
      allowProgramInput: true,
    },
  ];
  const effective = resolveShortcutBindings(environment, actions, overrides);
  expect(effective.issues.get("toggle-sidebar")).toEqual({
    reason: "conflict",
    conflicts: ["command-palette"],
  });
  const option = { ...key, code: "KeyD", key: "∂", metaKey: false, altKey: true };
  expect(
    matchEffectiveShortcut(effective, environment, "terminal", option, () => true),
  ).toBeUndefined();
});

test.each([
  ["Numpad0", "Insert"],
  ["Numpad1", "End"],
  ["Numpad2", "ArrowDown"],
  ["Numpad3", "PageDown"],
  ["Numpad4", "ArrowLeft"],
  ["Numpad5", "Clear"],
  ["Numpad6", "ArrowRight"],
  ["Numpad7", "Home"],
  ["Numpad8", "ArrowUp"],
  ["Numpad9", "PageUp"],
  ["NumpadDecimal", "Delete"],
  ["NumpadEnter", "Enter"],
])("数字锁关闭时 %s 与具名键 %s 在同一作用域冲突", (code, name) => {
  const effective = resolveShortcutBindings(desktop, actions, [
    { ...physical, trigger: { kind: "physical", code, modifiers: ["Control"] } },
    { ...character, trigger: { kind: "named", key: name, modifiers: ["Control"] } },
  ]);
  expect(effective.issues.get("toggle-sidebar")).toEqual({
    reason: "conflict",
    conflicts: ["command-palette"],
  });
  expect(
    matchEffectiveShortcut(
      effective,
      desktop,
      "terminal",
      { ...key, code, key: name, ctrlKey: true, metaKey: false },
      () => true,
    ),
  ).toBeUndefined();
});

test("布局映射尚未更新时，实际送达的双命中继续放行", () => {
  const environment = { ...desktop, layout: new Map([["KeyY", "y"]]) };
  const effective = resolveShortcutBindings(environment, actions, [physical, character]);
  expect(effective.issues.size).toBe(0);
  expect(
    matchEffectiveShortcut(effective, environment, "terminal", { ...key, key: "j" }, () => true),
  ).toBeUndefined();
});

test("显式添加别名保留主绑定，替换主绑定时旧组合停止", () => {
  const binding: ShortcutOverride = {
    action: "toggle-sidebar",
    kind: "bind",
    scope: "terminal",
    trigger: { kind: "named", key: "F8", modifiers: ["Control", "Shift"] },
    keepDefault: true,
  };
  const alias = { ...key, key: "F8", code: "F8", metaKey: false, ctrlKey: true, shiftKey: true };
  const primary = { ...key, key: "b", code: "KeyB", character: "b" };
  const withAlias = resolveShortcutBindings(desktop, ["toggle-sidebar"], [binding]);
  expect(matchEffectiveShortcut(withAlias, desktop, "terminal", alias, () => true)).toBe(
    "toggle-sidebar",
  );
  expect(matchEffectiveShortcut(withAlias, desktop, "workbench", primary, () => true)).toBe(
    "toggle-sidebar",
  );
  const replaced = resolveShortcutBindings(
    desktop,
    ["toggle-sidebar"],
    [{ ...binding, keepDefault: false }],
  );
  expect(
    matchEffectiveShortcut(replaced, desktop, "workbench", primary, () => true),
  ).toBeUndefined();
});

test("设备 schema 对整批绑定拒绝重复动作、无效版本与未声明动作", () => {
  const data = {
    version: 3,
    host: "web",
    platform: "linux",
    autoCopy: true,
    terminalExit: "F9",
    bindings: [physical],
  };
  expect(keyboardPreferencesSchema.safeParse(data).success).toBe(true);
  for (const bindings of [[physical, physical], [{ ...physical, action: "unknown" }]])
    expect(keyboardPreferencesSchema.safeParse({ ...data, bindings }).success).toBe(false);
  expect(keyboardPreferencesSchema.safeParse({ ...data, version: 4 }).success).toBe(false);
});

test("reading saved bindings drops a retired Command and keeps every other one", () => {
  const trigger = { kind: "physical", code: "KeyY", modifiers: ["Meta"] };
  const saved = {
    version: 3,
    host: "desktop",
    platform: "macos",
    autoCopy: true,
    optionMode: "leftAlt",
    bindings: [
      { action: "move-tab", kind: "bind", scope: "workbench", trigger },
      { action: "new-terminal", kind: "bind", scope: "workbench", trigger },
      { action: "redraw-terminal", kind: "disabled", scope: "workbench" },
    ],
  };
  const read = keyboardPreferencesSchema.parse(saved);
  expect(read).toEqual({ ...saved, bindings: saved.bindings.slice(1) });

  const effective = resolveShortcutBindings(
    desktop,
    ["new-terminal", "redraw-terminal"],
    read.bindings,
  );
  // The retired Command shared this key, so it must not count as a conflict either.
  expect(effective.issues.size).toBe(0);
  expect(effective.bindings.map(({ action }) => action)).toEqual(["new-terminal"]);
});

test("桌面只为当前退出组合保留终端作用域，普通编辑和导入得到同一冲突", () => {
  const controlShiftF12 = {
    ...key,
    key: "F12",
    code: "F12",
    ctrlKey: true,
    shiftKey: true,
    metaKey: false,
  };
  const trigger = {
    kind: "physical",
    code: "F12",
    modifiers: ["Control", "Shift"],
  } satisfies ShortcutTrigger;
  const binding = {
    action: "toggle-sidebar",
    kind: "bind",
    scope: "terminal",
    trigger,
  } satisfies ShortcutOverride;
  const environment = { ...desktop, terminalExit: "F12" } as const;
  const defaultExit = resolveShortcutBindings(desktop, actions, [binding]);
  expect(
    matchEffectiveShortcut(defaultExit, desktop, "terminal", controlShiftF12, () => true),
  ).toBe("toggle-sidebar");
  const current = resolveShortcutBindings(environment, actions, [binding]);
  expect(current.issues.get("toggle-sidebar")?.reason).toBe("terminal-exit-reserved");
  expect(
    matchEffectiveShortcut(current, environment, "terminal", controlShiftF12, () => true),
  ).toBeUndefined();
  const imported = resolveShortcutBindings(
    environment,
    actions,
    [{ action: "toggle-sidebar", kind: "terminal", scope: "terminal", triggers: [trigger] }],
    undefined,
    undefined,
    { terminalExit: "F12" },
  );
  expect(imported.issues.get("toggle-sidebar")?.reason).toBe("terminal-exit-reserved");
  expect(explicitlyPassesShortcut(imported, environment, controlShiftF12)).toBe(false);
  const workbench = resolveShortcutBindings(environment, actions, [
    { ...binding, scope: "workbench" },
  ]);
  expect(
    matchEffectiveShortcut(workbench, environment, "workbench", controlShiftF12, () => true),
  ).toBe("toggle-sidebar");
});

test("macOS 录制花括号时核对默认上一标签，已有显式字符仍优先", () => {
  const layout = new Map([["BracketLeft", "["]]);
  const environment = { ...desktop, layout };
  const delivered = { ...key, key: "{", code: "BracketLeft", shiftKey: true };
  const binding = {
    action: "toggle-sidebar",
    scope: "terminal",
    kind: "bind",
    trigger: { kind: "character", key: "{", modifiers: ["Meta", "Shift"] },
  } satisfies ShortcutOverride;
  const supported = ["previous-tab", "toggle-sidebar"] as const;
  const defaults = resolveShortcutBindings(environment, supported, []);
  const runtimePress = { ...delivered, character: "[" };
  expect(matchEffectiveShortcut(defaults, environment, "terminal", runtimePress, () => true)).toBe(
    "previous-tab",
  );
  const recorded = resolveShortcutBindings(environment, supported, [binding], undefined, {
    action: binding.action,
    press: delivered,
    layout,
  });
  expect(recorded.issues.get(binding.action)).toEqual({
    reason: "conflict",
    conflicts: ["previous-tab"],
  });
  const stored = resolveShortcutBindings(environment, supported, [binding]);
  expect(matchEffectiveShortcut(stored, environment, "terminal", runtimePress, () => true)).toBe(
    "toggle-sidebar",
  );
  const unknown = resolveShortcutBindings(desktop, supported, [binding], undefined, {
    action: binding.action,
    press: delivered,
    layout: undefined,
  });
  expect(unknown.issues.size).toBe(0);
  expect(matchEffectiveShortcut(unknown, desktop, "terminal", delivered, () => true)).toBe(
    "toggle-sidebar",
  );
});

test("toggle-scratch defaults to Ctrl+` off Apple, can be rebound, and detects conflicts", () => {
  const layout = new Map([["Backquote", "`"]]);
  const ctrlBackquote: ShortcutPress = {
    key: "`",
    code: "Backquote",
    ctrlKey: true,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    character: "`",
  };
  const supported = ["toggle-scratch", "toggle-files"] as const;

  for (const environment of [
    { host: "web", platform: "linux", layout },
  ] as const satisfies readonly ShortcutBindingEnvironment[]) {
    const defaults = resolveShortcutBindings(environment, supported, []);
    expect(defaults.issues.size).toBe(0);
    expect(
      matchEffectiveShortcut(defaults, environment, "terminal", ctrlBackquote, () => true),
    ).toBe("toggle-scratch");
  }

  for (const environment of [
    { host: "desktop", platform: "windows", layout },
    { host: "desktop", platform: "linux", layout },
  ] as const satisfies readonly ShortcutBindingEnvironment[]) {
    const defaults = resolveShortcutBindings(environment, supported, []);
    expect(defaults.issues.size).toBe(0);
    expect(
      matchEffectiveShortcut(defaults, environment, "terminal", ctrlBackquote, () => true),
    ).toBe("toggle-scratch");
    expect(
      matchEffectiveShortcut(defaults, environment, "workbench", ctrlBackquote, () => true),
    ).toBe("toggle-scratch");
  }

  const webLinux = {
    host: "web",
    platform: "linux",
    layout,
  } as const satisfies ShortcutBindingEnvironment;
  const reboundPress: ShortcutPress = {
    key: "\\",
    code: "Backslash",
    ctrlKey: true,
    altKey: false,
    metaKey: false,
    shiftKey: false,
  };
  const rebound = resolveShortcutBindings(webLinux, supported, [
    {
      action: "toggle-scratch",
      scope: "terminal",
      kind: "bind",
      trigger: { kind: "character", key: "\\", modifiers: ["Control"] },
    },
  ]);
  expect(rebound.issues.size).toBe(0);
  expect(
    matchEffectiveShortcut(rebound, webLinux, "terminal", ctrlBackquote, () => true),
  ).toBeUndefined();
  expect(matchEffectiveShortcut(rebound, webLinux, "terminal", reboundPress, () => true)).toBe(
    "toggle-scratch",
  );

  const conflictedByChar = resolveShortcutBindings(webLinux, supported, [
    {
      action: "toggle-files",
      scope: "terminal",
      kind: "bind",
      trigger: { kind: "character", key: "`", modifiers: ["Control"] },
    },
  ]);
  expect(conflictedByChar.issues.get("toggle-files")).toEqual({
    reason: "conflict",
    conflicts: ["toggle-scratch"],
  });
  expect(conflictedByChar.issues.get("toggle-scratch")).toEqual({
    reason: "conflict",
    conflicts: ["toggle-files"],
  });

  const conflictedByPhysical = resolveShortcutBindings(webLinux, supported, [
    {
      action: "toggle-files",
      scope: "terminal",
      kind: "bind",
      trigger: { kind: "physical", code: "Backquote", modifiers: ["Control"] },
    },
  ]);
  expect(conflictedByPhysical.issues.get("toggle-files")).toEqual({
    reason: "conflict",
    conflicts: ["toggle-scratch"],
  });
});

test("toggle-right-panel resolves Meta+Alt+b on Apple and Ctrl+Alt+b on Windows/Linux while still protecting AltGr", () => {
  const layout = new Map([["KeyB", "b"]]);
  const macGlyph: ShortcutPress = {
    key: "∫",
    code: "KeyB",
    ctrlKey: false,
    altKey: true,
    metaKey: true,
    shiftKey: false,
  };
  const pcPress: ShortcutPress = {
    key: "b",
    code: "KeyB",
    ctrlKey: true,
    altKey: true,
    metaKey: false,
    shiftKey: false,
    character: "b",
  };
  const supported = ["toggle-right-panel", "toggle-sidebar", "toggle-files"] as const;

  const desktopMac = { host: "desktop", platform: "macos", layout } as const;
  const macEffective = resolveShortcutBindings(desktopMac, supported, []);
  expect(macEffective.issues.size).toBe(0);
  expect(matchEffectiveShortcut(macEffective, desktopMac, "workbench", macGlyph, () => true)).toBe(
    "toggle-right-panel",
  );
  expect(matchEffectiveShortcut(macEffective, desktopMac, "terminal", macGlyph, () => true)).toBe(
    "toggle-right-panel",
  );

  for (const environment of [
    { host: "desktop", platform: "windows", layout },
    { host: "desktop", platform: "linux", layout },
  ] as const satisfies readonly ShortcutBindingEnvironment[]) {
    const effective = resolveShortcutBindings(environment, supported, []);
    expect(effective.issues.size).toBe(0);
    expect(matchEffectiveShortcut(effective, environment, "workbench", pcPress, () => true)).toBe(
      "toggle-right-panel",
    );
    expect(matchEffectiveShortcut(effective, environment, "terminal", pcPress, () => true)).toBe(
      "toggle-right-panel",
    );
    expect(
      matchEffectiveShortcut(
        effective,
        environment,
        "terminal",
        { ...pcPress, altGraph: true },
        () => true,
      ),
    ).toBeUndefined();
    expect(
      matchEffectiveShortcut(
        effective,
        environment,
        "terminal",
        { ...pcPress, key: "€", character: "€" },
        () => true,
      ),
    ).toBeUndefined();
  }

  const webMac = { host: "web", platform: "macos", apple: true, layout } as const;
  const webMacEffective = resolveShortcutBindings(webMac, supported, []);
  expect(matchEffectiveShortcut(webMacEffective, webMac, "terminal", macGlyph, () => true)).toBe(
    "toggle-right-panel",
  );

  const webLinux = { host: "web", platform: "linux", apple: false, layout } as const;
  const webLinuxEffective = resolveShortcutBindings(webLinux, supported, []);
  expect(matchEffectiveShortcut(webLinuxEffective, webLinux, "terminal", pcPress, () => true)).toBe(
    "toggle-right-panel",
  );
  expect(
    matchEffectiveShortcut(
      webLinuxEffective,
      webLinux,
      "terminal",
      { ...pcPress, altGraph: true },
      () => true,
    ),
  ).toBeUndefined();
});

test("one key finds in what has the focus, and is no conflict", () => {
  const find = ["terminal-search", "find-in-view"] as const;
  const press: ShortcutPress = { ...key, key: "f", code: "KeyF", character: "f" };
  for (const host of ["desktop", "web"] as const) {
    const environment = { ...desktop, host };
    const effective = resolveShortcutBindings(environment, find, []);
    expect([...effective.issues]).toEqual([]);
    const match = (scope: "terminal" | "workbench", available: readonly string[]) =>
      matchEffectiveShortcut(effective, environment, scope, press, (id) => available.includes(id));
    expect(match("terminal", find)).toBe("terminal-search");
    // The Web has one scope for its keys: there the caller says what the focus can run.
    const elsewhere = host === "web" ? "terminal" : "workbench";
    expect(match(elsewhere, ["find-in-view"])).toBe("find-in-view");
    expect(match(elsewhere, [])).toBeUndefined();
  }
});
