import { describe, expect, it } from "vitest";

import { MAX_TERMINAL_CLIPBOARD_TEXT, terminalClipboardWrite } from "./terminal-clipboard.ts";

// Program OSC 52 clipboard writes (SIGO-193): only allow when the user is viewing and focusing this terminal, within length cap; reads are never allowed (Host does not reply).
const focused = { paneFocused: true, windowFocused: true, visible: true };

describe("终端写剪贴板的放行规则", () => {
  it("窗格聚焦、窗口在前台且可见时放行", () => {
    expect(terminalClipboardWrite("hello", focused)).toBe("hello");
  });

  it("窗格没聚焦、窗口在后台或窗格隐藏时都不写", () => {
    expect(terminalClipboardWrite("x", { ...focused, paneFocused: false })).toBeUndefined();
    expect(terminalClipboardWrite("x", { ...focused, windowFocused: false })).toBeUndefined();
    expect(terminalClipboardWrite("x", { ...focused, visible: false })).toBeUndefined();
  });

  it("空内容与超长内容不写（不截断成半截）", () => {
    expect(terminalClipboardWrite("", focused)).toBeUndefined();
    expect(MAX_TERMINAL_CLIPBOARD_TEXT).toBe(1_000_000);
    expect(terminalClipboardWrite("a".repeat(1_000_001), focused)).toBeUndefined();
    expect(terminalClipboardWrite("a".repeat(1_000_000), focused)).toHaveLength(1_000_000);
  });
});
