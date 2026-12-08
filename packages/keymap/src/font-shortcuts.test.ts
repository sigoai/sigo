import { expect, test } from "vitest";

import {
  DESKTOP_MENU_ACTIONS,
  isWebHostKey,
  matchEffectiveShortcut,
  resolveShortcutBindings,
  type ShortcutBindingEnvironment,
  type ShortcutPress,
} from "./index.ts";

const desktop = {
  host: "desktop",
  platform: "macos",
} as const satisfies ShortcutBindingEnvironment;

const key: ShortcutPress = {
  key: "y",
  code: "KeyY",
  ctrlKey: false,
  altKey: false,
  metaKey: true,
  shiftKey: false,
};

test("字号与回看动作只在桌面终端菜单登记一次", () => {
  expect(DESKTOP_MENU_ACTIONS.filter(({ id }) => /^(font|scroll)-/.test(id))).toEqual([
    { id: "font-increase", menu: "terminal" },
    { id: "font-decrease", menu: "terminal" },
    { id: "font-reset", menu: "terminal" },
    { id: "scroll-page-up", menu: "terminal" },
    { id: "scroll-page-down", menu: "terminal" },
    { id: "scroll-top", menu: "terminal" },
    { id: "scroll-bottom", menu: "terminal" },
  ]);
});

test("浏览器保留数字键盘缩放复原，关闭数字锁仍可用 Insert", () => {
  expect(isWebHostKey({ ...key, key: "0", code: "Numpad0" }, true)).toBe(true);
  expect(isWebHostKey({ ...key, key: "Insert", code: "Numpad0" }, true)).toBe(false);
});

test("桌面工作台重绑让出宿主缩放，同一组合仍可在终端显式绑定", () => {
  const results = (scope: "workbench" | "terminal") =>
    resolveShortcutBindings(
      desktop,
      ["new-space"],
      [
        {
          action: "new-space",
          kind: "bind",
          scope,
          trigger: {
            kind: "character",
            key: "=",
            modifiers: ["Meta"],
          },
        },
      ],
    );
  expect(results("workbench").issues.get("new-space")?.reason).toBe("host-reserved");
  const terminal = results("terminal");
  expect(terminal.issues.has("new-space")).toBe(false);
  expect(
    matchEffectiveShortcut(
      terminal,
      desktop,
      "terminal",
      { ...key, code: "Equal", key: "=" },
      () => true,
    ),
  ).toBe("new-space");
});

test("工作台物理组合用录制交付的加号确认缩放保留", () => {
  const environment = { ...desktop, layout: new Map([["Equal", "="]]) };
  const overrides = [
    {
      action: "new-space",
      scope: "workbench",
      kind: "bind",
      trigger: { kind: "physical", code: "Equal", modifiers: ["Shift", "Meta"] },
    },
  ] satisfies Parameters<typeof resolveShortcutBindings>[2];
  expect(resolveShortcutBindings(environment, ["new-space"], overrides).issues.size).toBe(0);
  const observation = {
    action: "new-space",
    press: { ...key, code: "Equal", key: "+", shiftKey: true },
    layout: environment.layout,
  } as const;
  expect(
    resolveShortcutBindings(
      environment,
      ["new-space"],
      overrides,
      undefined,
      observation,
    ).issues.get("new-space")?.reason,
  ).toBe("host-reserved");
});

test("Windows AZERTY 实交付 6 保留标签导航，减小字号仍支持减号和小键盘", () => {
  const environment = {
    host: "desktop",
    platform: "windows",
    layout: new Map([["Digit6", "-"]]),
  } as const;
  const effective = resolveShortcutBindings(environment, ["select-tab-6", "font-decrease"], []);
  const press = { ...key, code: "Digit6", key: "6", ctrlKey: true, shiftKey: true, metaKey: false };
  expect(matchEffectiveShortcut(effective, environment, "terminal", press, () => true)).toBe(
    "select-tab-6",
  );
  expect(
    matchEffectiveShortcut(
      effective,
      environment,
      "terminal",
      press,
      (id) => id !== "select-tab-6",
    ),
  ).toBeUndefined();
  expect(
    matchEffectiveShortcut(effective, environment, "terminal", { ...press, key: "-" }, () => true),
  ).toBe("font-decrease");
  expect(
    matchEffectiveShortcut(
      effective,
      environment,
      "terminal",
      { ...press, code: "NumpadSubtract", key: "-" },
      () => true,
    ),
  ).toBe("font-decrease");
});

test("桌面字号用实际符号与已确认底键，浏览器保留宿主缩放", () => {
  const fonts = ["font-increase", "font-decrease", "font-reset"] as const;
  const macos = {
    ...desktop,
    layout: new Map([
      ["Equal", "="],
      ["BracketRight", "+"],
      ["Digit0", "0"],
      ["KeyQ", "a"],
    ]),
  };
  const macBindings = resolveShortcutBindings(macos, fonts, []);
  const matchMac = (candidate: Partial<ShortcutPress>) =>
    matchEffectiveShortcut(
      macBindings,
      macos,
      "terminal",
      { ...key, character: candidate.key, ...candidate },
      () => true,
    );

  expect(matchMac({ code: "Equal", key: "+", character: undefined, shiftKey: true })).toBe(
    "font-increase",
  );
  expect(matchMac({ code: "Equal", key: "=" })).toBe("font-increase");
  expect(matchMac({ code: "BracketRight", key: "+" })).toBe("font-increase");
  expect(matchMac({ code: "NumpadAdd", key: "+" })).toBe("font-increase");
  expect(matchMac({ code: "NumpadSubtract", key: "-" })).toBe("font-decrease");
  expect(matchMac({ code: "Numpad0", key: "0" })).toBe("font-reset");
  expect(matchMac({ code: "Numpad0", key: "Insert" })).toBeUndefined();
  expect(
    matchMac({ code: "KeyQ", key: "+", character: undefined, shiftKey: true }),
  ).toBeUndefined();
  expect(matchMac({ code: "NumpadSubtract", key: "-", shiftKey: true })).toBeUndefined();
  expect(matchMac({ code: "Digit0", key: "0", shiftKey: true })).toBeUndefined();

  for (const platform of ["windows", "linux"] as const) {
    const pc = {
      ...desktop,
      platform,
      layout: new Map([
        ["Equal", "="],
        ["Minus", "-"],
        ["Digit0", "0"],
      ]),
    };
    const pcBindings = resolveShortcutBindings(pc, fonts, []);
    const matchPc = (candidate: Partial<ShortcutPress>) =>
      matchEffectiveShortcut(
        pcBindings,
        pc,
        "terminal",
        {
          ...key,
          metaKey: false,
          ctrlKey: true,
          shiftKey: true,
          character: candidate.key,
          ...candidate,
        },
        () => true,
      );
    expect(matchPc({ code: "Equal", key: "+" })).toBe("font-increase");
    expect(matchPc({ code: "Equal", key: "=" })).toBe("font-increase");
    expect(matchPc({ code: "NumpadAdd", key: "+" })).toBe("font-increase");
    expect(matchPc({ code: "Minus", key: "_" })).toBe("font-decrease");
    expect(matchPc({ code: "Digit0", key: ")" })).toBe("font-reset");
    const azerty = { ...pc, layout: new Map([["Digit0", "à"]]) };
    expect(
      matchEffectiveShortcut(
        resolveShortcutBindings(azerty, fonts, []),
        azerty,
        "terminal",
        { ...key, code: "Digit0", key: "0", ctrlKey: true, shiftKey: true, metaKey: false },
        () => true,
      ),
    ).toBe("font-reset");
    expect(matchPc({ code: "Equal", key: "+", altKey: true, altGraph: true })).toBeUndefined();
    expect(matchPc({ code: "Equal", key: "+", isComposing: true })).toBeUndefined();
    expect(matchPc({ code: "Equal", key: "=", shiftKey: false })).toBeUndefined();
    const actions = [...fonts, "terminal-search"] as const;
    const overrides = [
      {
        action: "terminal-search",
        scope: "terminal",
        kind: "bind",
        trigger: { kind: "character", key: "_", modifiers: ["Control", "Shift"] },
      },
    ] satisfies Parameters<typeof resolveShortcutBindings>[2];
    const delivered = {
      ...key,
      code: "Minus",
      key: "_",
      ctrlKey: true,
      shiftKey: true,
      metaKey: false,
    };
    const explicit = resolveShortcutBindings(pc, actions, overrides);
    expect(explicit.issues.has("terminal-search")).toBe(false);
    expect(matchEffectiveShortcut(explicit, pc, "terminal", delivered, () => true)).toBe(
      "terminal-search",
    );
    const observation = { action: "terminal-search", press: delivered, layout: pc.layout } as const;
    expect(
      resolveShortcutBindings(pc, actions, overrides, undefined, observation).issues.get(
        "terminal-search",
      ),
    ).toEqual({ reason: "conflict", conflicts: ["font-decrease"] });
  }

  const web = { ...macos, host: "web" } as const;
  const webBindings = resolveShortcutBindings(web, fonts, [
    {
      action: "font-increase",
      scope: "terminal",
      kind: "bind",
      trigger: { kind: "named", key: "F7", modifiers: ["Meta", "Shift"] },
    },
    {
      action: "font-reset",
      scope: "terminal",
      kind: "bind",
      trigger: { kind: "physical", code: "Numpad0", modifiers: ["Meta"] },
    },
  ]);
  expect(webBindings.issues.get("font-reset")?.reason).toBe("host-reserved");
  const custom = { ...key, key: "F7", code: "F7", shiftKey: true };
  expect(matchEffectiveShortcut(webBindings, web, "terminal", custom, () => true)).toBe(
    "font-increase",
  );
  expect(matchEffectiveShortcut(webBindings, web, "workbench", custom, () => true)).toBeUndefined();
  expect(
    matchEffectiveShortcut(
      webBindings,
      web,
      "terminal",
      { ...key, code: "Equal", key: "+" },
      () => true,
    ),
  ).toBeUndefined();
});
