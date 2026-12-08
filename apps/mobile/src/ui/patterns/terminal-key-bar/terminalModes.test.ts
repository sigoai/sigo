import { describe, expect, it } from "vitest";

import { createTerminalModeTracker, DEFAULT_TERMINAL_MODES } from "./terminalModes.ts";

describe("TerminalModeTracker", () => {
  it("DECCKM 的 h / l 切换应用光标模式，组合参数也认", () => {
    const tracker = createTerminalModeTracker();
    expect(tracker.state).toEqual(DEFAULT_TERMINAL_MODES);
    expect(tracker.consume("\x1b[?1h")).toBe(true);
    expect(tracker.state.applicationCursorKeys).toBe(true);
    expect(tracker.consume("\x1b[?1;2h")).toBe(false);
    expect(tracker.state.applicationCursorKeys).toBe(true);
    expect(tracker.consume("\x1b[?1l")).toBe(true);
    expect(tracker.state.applicationCursorKeys).toBe(false);
  });

  it("跨块的 CSI 拼起来再判断，不因为分块漏掉模式", () => {
    const tracker = createTerminalModeTracker();
    expect(tracker.consume("\x1b[?1")).toBe(false);
    expect(tracker.state.applicationCursorKeys).toBe(false);
    expect(tracker.consume("h")).toBe(true);
    expect(tracker.state.applicationCursorKeys).toBe(true);
  });

  it("跨块启用 bracketed paste，复位后回到普通模式", () => {
    const tracker = createTerminalModeTracker();
    tracker.consume("\x1b");
    tracker.consume("[?25;2004");
    tracker.consume("h");
    expect(tracker.bracketedPaste).toBe(true);
    tracker.consume("\x1b[?2004l");
    expect(tracker.bracketedPaste).toBe(false);
    tracker.consume("\x1b[?2004h");
    tracker.reset();
    expect(tracker.bracketedPaste).toBe(false);
  });

  it("kitty flags 入栈、出栈与设置 / 或 / 清", () => {
    const tracker = createTerminalModeTracker();
    expect(tracker.consume("\x1b[>1u")).toBe(true);
    expect(tracker.state.kittyKeyboardFlags).toBe(1);
    expect(tracker.consume("\x1b[>5u")).toBe(true);
    expect(tracker.state.kittyKeyboardFlags).toBe(5);
    expect(tracker.consume("\x1b[<u")).toBe(true);
    expect(tracker.state.kittyKeyboardFlags).toBe(1);
    expect(tracker.consume("\x1b[=2;2u")).toBe(true);
    expect(tracker.state.kittyKeyboardFlags).toBe(3);
    expect(tracker.consume("\x1b[=2;3u")).toBe(true);
    expect(tracker.state.kittyKeyboardFlags).toBe(1);
  });

  it("普通 CSI 不改变模式，reset 回到默认", () => {
    const tracker = createTerminalModeTracker();
    expect(tracker.consume("\x1b[31m\x1b[2J\x1b[?25l")).toBe(false);
    expect(tracker.consume("\x1b[?1h\x1b[>1u")).toBe(true);
    tracker.reset();
    expect(tracker.state).toEqual(DEFAULT_TERMINAL_MODES);
  });
});
