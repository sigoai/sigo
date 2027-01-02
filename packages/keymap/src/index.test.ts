import { describe, expect, test } from "vitest";

import {
  isShortcutId,
  resolveDesktopShortcut,
  matchesTerminalEntry,
  matchesTerminalExit,
  isWebHostKey,
  matchWebShortcut,
  webShortcutChord,
  desktopShortcutLabel,
  type KeyPress,
} from "./index.ts";

describe("终端焦点键与浏览器保留键", () => {
  test("Web 窗格放大匹配带平台修饰的 Shift+Enter", () => {
    const mac = { ...press("Enter", { metaKey: true, shiftKey: true }), key: "Enter" };
    const pc = { ...press("Enter", { ctrlKey: true, shiftKey: true }), key: "Enter" };
    expect(matchWebShortcut(mac, true)).toBe("toggle-pane-zoom");
    expect(matchWebShortcut(pc, false)).toBe("toggle-pane-zoom");
    expect(matchWebShortcut(pc, true)).toBeUndefined();
    expect(matchWebShortcut({ ...pc, shiftKey: false }, false)).toBeUndefined();
    expect(matchWebShortcut({ ...pc, altKey: true }, false)).toBeUndefined();
  });

  test("Cmd+Enter opens Scratch as a pane on macOS, other platforms have no key for it", () => {
    const mac = { ...press("Enter", { metaKey: true }), key: "Enter" };
    const pc = { ...press("Enter", { ctrlKey: true }), key: "Enter" };
    expect(webShortcutChord("open-scratch-as-pane", true)).toBe("Meta+Enter");
    expect(webShortcutChord("open-scratch-as-pane", false)).toBeUndefined();
    expect(matchWebShortcut(mac, true)).toBe("open-scratch-as-pane");
    expect(matchWebShortcut(pc, false)).toBeUndefined();
  });

  test("地址栏与标签键按浏览器和精确修饰键放行", () => {
    const chrome = { browser: "chromium", platform: "linux" } as const;
    const firefox = { browser: "firefox", platform: "linux" } as const;
    const key = (name: string, code: string, mods: Parameters<typeof press>[1]) => ({
      ...press(code, mods),
      key: name,
    });
    const ctrl = { ctrlKey: true };
    const alt = { altKey: true };
    for (const event of [
      key("F4", "F4", ctrl),
      key("F5", "F5", ctrl),
      key("F6", "F6", {}),
      key("d", "KeyD", alt),
      key("e", "KeyE", ctrl),
    ])
      expect(isWebHostKey(event, false, chrome)).toBe(true);
    expect(isWebHostKey(key("1", "Digit1", alt), false, firefox)).toBe(true);
    expect(isWebHostKey(key("1", "Digit1", alt), false, chrome)).toBe(false);
    expect(isWebHostKey(key("1", "Digit1", alt), false, { ...firefox, platform: "windows" })).toBe(
      false,
    );
    const macNext = key("ArrowRight", "ArrowRight", { altKey: true, metaKey: true });
    expect(isWebHostKey(macNext, true, { ...chrome, platform: "macos" })).toBe(true);
    expect(isWebHostKey(macNext, true, { browser: "safari", platform: "macos" })).toBe(false);
    expect(isWebHostKey(key("F4", "F4", { ...ctrl, shiftKey: true }), false, chrome)).toBe(false);
    expect(isWebHostKey(key("E", "KeyE", { ...ctrl, shiftKey: true }), false, chrome)).toBe(false);
    expect(isWebHostKey(key("D", "KeyD", { ...alt, shiftKey: true }), false, chrome)).toBe(false);
    expect(isWebHostKey(key("F6", "F6", { shiftKey: true }), false, chrome)).toBe(false);
  });
  test("精确 Enter 进入、桌面 Shift+Escape 退出，额外修饰不会命中", () => {
    const escape = press("Escape", { shiftKey: true });
    expect(matchesTerminalExit({ ...escape, key: "Escape" }, "Escape")).toBe(true);
    for (const extra of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
      expect(matchesTerminalExit({ ...escape, ...extra, key: "Escape" }, "Escape")).toBe(false);
      expect(matchesTerminalEntry({ ...press("Enter"), ...extra, key: "Enter" })).toBe(false);
    }
    expect(matchesTerminalEntry({ ...press("Enter"), key: "Enter" })).toBe(true);
    expect(matchesTerminalExit({ ...press("Escape"), key: "Escape" }, "Escape")).toBe(false);
  });

  test("Web 保留打印、工具和地址栏，分屏只匹配已声明的焦点键", () => {
    for (const [key, code, modifiers] of [
      ["P", "KeyP", { ctrlKey: true, shiftKey: true }],
      ["J", "KeyJ", { ctrlKey: true, shiftKey: true }],
      ["t", "KeyT", { ctrlKey: true }],
      ["l", "KeyL", { ctrlKey: true }],
      ["Tab", "Tab", { ctrlKey: true }],
      ["+", "Equal", { ctrlKey: true }],
      ["F12", "F12", {}],
    ] as const) {
      const event = { ...press(code, modifiers), key };
      expect(isWebHostKey(event, false)).toBe(true);
      expect(matchWebShortcut(event, false)).toBeUndefined();
    }
    expect(
      matchWebShortcut({ ...press("KeyO", { ctrlKey: true, shiftKey: true }), key: "O" }, false),
    ).toBe("split-right");
    expect(isWebHostKey({ ...press("KeyK", { ctrlKey: true }), key: "k" }, false)).toBe(true);
    expect(
      matchWebShortcut({ ...press("KeyK", { ctrlKey: true }), key: "k" }, false),
    ).toBeUndefined();
  });

  test("Web root search uses Cmd+K and Ctrl+Shift+K, except Firefox keeps Ctrl+Shift+K", () => {
    const mac = { ...press("KeyK", { metaKey: true }), key: "k" };
    const pc = { ...press("KeyK", { ctrlKey: true, shiftKey: true }), key: "K" };
    const chrome = { browser: "chromium", platform: "windows" } as const;
    const firefox = { browser: "firefox", platform: "linux" } as const;
    expect(webShortcutChord("command-palette", true)).toBe("Meta+KeyK");
    expect(webShortcutChord("command-palette", false, "chromium")).toBe("Ctrl+Shift+KeyK");
    expect(webShortcutChord("command-palette", false, "firefox")).toBeUndefined();
    expect(webShortcutChord("command-palette", true, "firefox")).toBe("Meta+KeyK");
    expect(matchWebShortcut(mac, true)).toBe("command-palette");
    expect(matchWebShortcut(pc, false)).toBe("command-palette");
    expect(matchWebShortcut(pc, false, undefined, "chromium")).toBe("command-palette");
    expect(matchWebShortcut(pc, false, undefined, "firefox")).toBeUndefined();
    expect(matchWebShortcut(mac, true, undefined, "firefox")).toBe("command-palette");
    expect(isWebHostKey(mac, true, { browser: "chromium", platform: "macos" })).toBe(false);
    expect(isWebHostKey(pc, false, chrome)).toBe(false);
    expect(isWebHostKey(pc, false, firefox)).toBe(true);
  });

  test("Web 分屏跟随可靠的语义字符，物理位置冲突和未知字符放行", () => {
    const pc = { ctrlKey: true, shiftKey: true };
    expect(matchWebShortcut({ ...press("KeyW", pc), key: "O" }, false)).toBe("split-right");
    expect(matchWebShortcut({ ...press("KeyY", pc), key: "E" }, false)).toBe("split-down");
    expect(matchWebShortcut({ ...press("KeyO", pc), key: "A" }, false)).toBeUndefined();
    expect(matchWebShortcut({ ...press("KeyE", pc), key: "Dead" }, false)).toBeUndefined();
    expect(matchWebShortcut({ ...press("KeyQ", { metaKey: true }), key: "d" }, true)).toBe(
      "split-right",
    );
    expect(
      matchWebShortcut({ ...press("KeyD", { metaKey: true }), key: "q" }, true),
    ).toBeUndefined();
    expect(
      matchWebShortcut({ ...press("KeyO", { ctrlKey: true }), key: "O" }, false),
    ).toBeUndefined();
    expect(
      matchWebShortcut({ ...press("KeyO", { ...pc, altKey: true }), key: "O" }, false),
    ).toBeUndefined();
    expect(matchWebShortcut({ ...press("KeyO", pc), key: "O" }, false, "a")).toBeUndefined();
  });

  test("copies terminal IDs with a period key and yields to browsers with a Stop shortcut", () => {
    const mac = { ...press("Period", { metaKey: true }), key: "." };
    const pc = { ...press("Period", { ctrlKey: true, shiftKey: true }), key: ">" };
    expect(resolveDesktopShortcut({ ...mac, character: "." }, "macos", ["copy-terminal-id"])).toBe(
      "copy-terminal-id",
    );
    expect(resolveDesktopShortcut(pc, "windows", ["copy-terminal-id"])).toBe("copy-terminal-id");
    for (const browser of ["chromium", "firefox", "safari"] as const) {
      expect(webShortcutChord("copy-terminal-id", true, browser)).toBeUndefined();
      expect(isWebHostKey(mac, true, { browser, platform: "macos" })).toBe(true);
    }
    expect(matchWebShortcut(pc, false, undefined, "chromium")).toBe("copy-terminal-id");
  });

  test("Web 搜索沿用语义键匹配并保留各平台的修饰键", () => {
    const mac = { ...press("KeyU", { metaKey: true }), key: "f" };
    const pc = { ...press("KeyF", { ctrlKey: true, shiftKey: true }), key: "F" };
    expect(webShortcutChord("terminal-search", true)).toBe("Meta+KeyF");
    expect(webShortcutChord("terminal-search", false)).toBe("Ctrl+Shift+KeyF");
    expect(matchWebShortcut(mac, true, "f")).toBe("terminal-search");
    expect(matchWebShortcut(mac, true, "u")).toBeUndefined();
    expect(matchWebShortcut(pc, false)).toBe("terminal-search");
    expect(isWebHostKey(mac, true)).toBe(false);
    expect(isWebHostKey(pc, false)).toBe(false);
    expect(matchWebShortcut({ ...pc, key: "f", shiftKey: false }, false)).toBe("find-in-view");
    expect(matchWebShortcut({ ...pc, altKey: true }, false)).toBeUndefined();
  });
});

function press(code: string, keys: Partial<Omit<KeyPress, "code">> = {}): KeyPress {
  return { code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...keys };
}

describe("桌面默认解析", () => {
  test("动作身份包括有键和无默认键的动作", () => {
    expect(isShortcutId("next-attention")).toBe(true);
    expect(isShortcutId("keyboard-settings")).toBe(true);
    expect(isShortcutId("next")).toBe(false);
    expect(isShortcutId(undefined)).toBe(false);
  });

  test("侧栏跟随布局字符并区分 Shift 与 CapsLock", () => {
    const mac = { metaKey: true };
    const pc = { ctrlKey: true, shiftKey: true };
    const resolve = (
      key: string,
      code: string,
      character: string | undefined,
      mods: typeof mac | typeof pc,
      platform: "macos" | "windows" = "macos",
    ) =>
      resolveDesktopShortcut({ ...press(code, mods), key, character }, platform, [
        "toggle-sidebar",
      ]);
    expect(resolve("b", "KeyN", "b", mac)).toBe("toggle-sidebar");
    expect(resolve("B", "KeyN", "b", mac)).toBe("toggle-sidebar");
    expect(
      resolveDesktopShortcut(
        { ...press("KeyN", { ...mac, shiftKey: true }), key: "B", character: "b" },
        "macos",
        ["toggle-sidebar"],
      ),
    ).toBeUndefined();
    expect(resolve("и", "KeyB", "и", mac)).toBeUndefined();
    expect(resolve("b", "KeyB", undefined, mac)).toBeUndefined();
    expect(resolve("\\", "Backslash", "\\", mac)).toBeUndefined();
    expect(resolve("B", "KeyN", "b", pc, "windows")).toBe("toggle-sidebar");
  });

  test("匹配具名键无需布局；保护组字与 AltGr，且无可用动作时放行", () => {
    const sidebar = {
      ...press("KeyB", { ctrlKey: true, shiftKey: true }),
      key: "B",
      character: "b",
    };
    expect(resolveDesktopShortcut(sidebar, "linux", [])).toBeUndefined();
    expect(
      resolveDesktopShortcut({ ...sidebar, isComposing: true }, "linux", ["toggle-sidebar"]),
    ).toBeUndefined();
    expect(
      resolveDesktopShortcut({ ...sidebar, altGraph: true }, "linux", ["toggle-sidebar"]),
    ).toBeUndefined();
    const tab = { ...press("Unidentified", { ctrlKey: true }), key: "PageDown" };
    expect(resolveDesktopShortcut(tab, "linux", ["next-tab"])).toBe("next-tab");
    expect(resolveDesktopShortcut(tab, "windows", ["next-tab"])).toBeUndefined();
  });

  test("标签与真实平台默认一致", () => {
    expect(desktopShortcutLabel("toggle-sidebar", "macos")).toBe("⌘B");
    expect(desktopShortcutLabel("toggle-sidebar", "windows")).toBe("Ctrl+Shift+B");
    expect(desktopShortcutLabel("toggle-sidebar", "linux")).toBe("Ctrl+Shift+B");
    expect(desktopShortcutLabel("command-palette", "macos")).toBe("⌘K");
    expect(desktopShortcutLabel("settings", "linux")).toBe("");
    expect(desktopShortcutLabel("next-attention", "windows")).toBe("");
    expect(desktopShortcutLabel("next-attention", "macos")).toBe("⇧⌘J");
    expect(desktopShortcutLabel("toggle-scratch", "macos")).toBe("⌘J");
    expect(desktopShortcutLabel("toggle-scratch", "windows")).toBe("Ctrl+`");
    expect(desktopShortcutLabel("toggle-scratch", "linux")).toBe("Ctrl+`");
  });

  test("toggle-scratch defaults to Cmd+J on Apple and Ctrl+` elsewhere; next-attention has no Web chord", () => {
    const ctrlBackquote = { ...press("Backquote", { ctrlKey: true }), key: "`" };
    expect(isShortcutId("toggle-scratch")).toBe(true);
    expect(webShortcutChord("toggle-scratch", true)).toBe("Meta+KeyJ");
    expect(webShortcutChord("next-attention", true)).toBeUndefined();
    expect(webShortcutChord("next-attention", false)).toBeUndefined();
    expect(webShortcutChord("toggle-scratch", false)).toBe("Ctrl+`");
    expect(matchWebShortcut({ ...press("KeyJ", { metaKey: true }), key: "j" }, true)).toBe(
      "toggle-scratch",
    );
    expect(matchWebShortcut(ctrlBackquote, true)).toBeUndefined();
    expect(matchWebShortcut(ctrlBackquote, false)).toBe("toggle-scratch");
    expect(matchWebShortcut(ctrlBackquote, true, "`")).toBeUndefined();
    expect(matchWebShortcut(ctrlBackquote, true, "§")).toBeUndefined();
    expect(matchWebShortcut({ ...ctrlBackquote, shiftKey: true }, true)).toBeUndefined();
    expect(matchWebShortcut({ ...ctrlBackquote, metaKey: true }, true)).toBeUndefined();
    expect(isWebHostKey(ctrlBackquote, true)).toBe(false);
    expect(isWebHostKey(ctrlBackquote, false)).toBe(false);
    expect(
      resolveDesktopShortcut({ ...ctrlBackquote, character: "`" }, "macos", [
        "toggle-scratch",
        "next-attention",
      ]),
    ).toBeUndefined();
    expect(
      resolveDesktopShortcut({ ...ctrlBackquote, character: "`" }, "linux", ["toggle-scratch"]),
    ).toBe("toggle-scratch");
  });

  test("toggle-right-panel defaults to Meta+Alt+b on Apple and Ctrl+Alt+b on non-Apple across Web and Desktop", () => {
    const macChar = { ...press("KeyB", { metaKey: true, altKey: true }), key: "b" };
    // macOS Option+Cmd+B delivers the Option-modified symbol "∫" on US QWERTY layouts.
    const macOptionGlyph = { ...press("KeyB", { metaKey: true, altKey: true }), key: "∫" };
    const pc = { ...press("KeyB", { ctrlKey: true, altKey: true }), key: "b" };

    expect(isShortcutId("toggle-right-panel")).toBe(true);
    expect(desktopShortcutLabel("toggle-right-panel", "macos")).toBe("⌥⌘B");
    expect(desktopShortcutLabel("toggle-right-panel", "windows")).toBe("Ctrl+Alt+B");
    expect(desktopShortcutLabel("toggle-right-panel", "linux")).toBe("Ctrl+Alt+B");
    expect(webShortcutChord("toggle-right-panel", true)).toBe("Meta+Alt+KeyB");
    expect(webShortcutChord("toggle-right-panel", false)).toBe("Ctrl+Alt+KeyB");

    expect(matchWebShortcut(macChar, true)).toBe("toggle-right-panel");
    expect(matchWebShortcut(macOptionGlyph, true)).toBe("toggle-right-panel");
    expect(matchWebShortcut(macOptionGlyph, true, "b")).toBe("toggle-right-panel");
    expect(
      matchWebShortcut({ ...press("KeyN", { metaKey: true, altKey: true }), key: "∫" }, true, "b"),
    ).toBe("toggle-right-panel");
    expect(matchWebShortcut({ ...macOptionGlyph, key: "и" }, true, "и")).toBeUndefined();
    expect(matchWebShortcut({ ...macOptionGlyph, key: "и" }, true)).toBeUndefined();
    expect(matchWebShortcut({ ...macChar, key: "a" }, true, "b")).toBeUndefined();
    expect(matchWebShortcut({ ...macChar, shiftKey: true }, true)).toBeUndefined();

    expect(matchWebShortcut(pc, false)).toBe("toggle-right-panel");
    expect(matchWebShortcut({ ...pc, key: "B" }, false, "b")).toBe("toggle-right-panel");
    expect(matchWebShortcut(pc, false, "a")).toBeUndefined();
    expect(matchWebShortcut({ ...pc, shiftKey: true }, false)).toBeUndefined();
    expect(matchWebShortcut({ ...pc, key: "Ð" }, false)).toBeUndefined();

    expect(isWebHostKey(macOptionGlyph, true, { browser: "chromium", platform: "macos" })).toBe(
      false,
    );
    expect(isWebHostKey(macOptionGlyph, true, { browser: "firefox", platform: "macos" })).toBe(
      false,
    );
    expect(isWebHostKey(pc, false, { browser: "chromium", platform: "windows" })).toBe(false);
    expect(isWebHostKey(pc, false, { browser: "firefox", platform: "linux" })).toBe(false);

    expect(
      resolveDesktopShortcut({ ...macOptionGlyph, character: "b" }, "macos", [
        "toggle-right-panel",
      ]),
    ).toBe("toggle-right-panel");
    expect(
      resolveDesktopShortcut({ ...pc, character: "b" }, "windows", ["toggle-right-panel"]),
    ).toBe("toggle-right-panel");
    expect(resolveDesktopShortcut({ ...pc, character: "b" }, "linux", ["toggle-right-panel"])).toBe(
      "toggle-right-panel",
    );
  });
});

describe("binding layer only (ADR-0065, SIGO-737)", () => {
  test("binds keys to Command ids without owning action presentation", async () => {
    const exports = Object.keys(await import("./index.ts"));
    for (const legacy of [
      "SHORTCUT_ACTIONS",
      "shortcutScopeLabel",
      "sidebarActionLabel",
      "DESKTOP_MENU_ACTIONS",
    ])
      expect(exports).not.toContain(legacy);
  });

  test("lists the Commands connected on Desktop by id only", async () => {
    const { DESKTOP_COMMAND_IDS } = await import("./index.ts");
    expect(DESKTOP_COMMAND_IDS).toContain("toggle-sidebar");
    expect(DESKTOP_COMMAND_IDS).toContain("search-spaces");
    expect(DESKTOP_COMMAND_IDS.every((id) => typeof id === "string")).toBe(true);
  });
});
