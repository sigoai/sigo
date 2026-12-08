import { describe, expect, it } from "vitest";

import {
  encodeTerminalArrow,
  encodeTerminalKey,
  nextModifiers,
  TERMINAL_ENTER_KEY,
  TERMINAL_KEY_PAGES,
  type TerminalKeyDefinition,
  type TerminalModifiers,
} from "./terminalKeys.ts";
import { DEFAULT_TERMINAL_MODES, type TerminalModes } from "./terminalModes.ts";

const NONE: TerminalModifiers = { ctrl: false, alt: false };
const CTRL: TerminalModifiers = { ctrl: true, alt: false };
const ALT: TerminalModifiers = { ctrl: false, alt: true };

function ascii(text: string): number[] {
  return Array.from({ length: text.length }, (_, index) => text.charCodeAt(index));
}

function key(id: string): TerminalKeyDefinition {
  for (const page of TERMINAL_KEY_PAGES) {
    const match = page.keys.find((candidate) => candidate.id === id);
    if (match) return match;
  }
  throw new Error(`没有键 ${id}`);
}

describe("terminalKeys", () => {
  it("3 页共 18 个键面，每页 6 个", () => {
    expect(TERMINAL_KEY_PAGES).toHaveLength(3);
    expect(TERMINAL_KEY_PAGES.map((page) => page.keys.length)).toEqual([6, 6, 6]);
    expect(
      new Set(TERMINAL_KEY_PAGES.flatMap((page) => page.keys.map((item) => item.id))).size,
    ).toBe(18);
  });

  it("文本、回车、esc、Tab、Shift Tab、退格与符号的字节", () => {
    expect(encodeTerminalKey(TERMINAL_ENTER_KEY, NONE)).toEqual([0x0d]);
    expect(encodeTerminalKey(key("escape"), NONE)).toEqual([0x1b]);
    expect(encodeTerminalKey(key("tab"), NONE)).toEqual([0x09]);
    expect(encodeTerminalKey(key("shift-tab"), NONE)).toEqual([0x1b, 0x5b, 0x5a]);
    expect(encodeTerminalKey(key("backspace"), NONE)).toEqual([0x7f]);
    expect(encodeTerminalKey(key("pipe"), NONE)).toEqual([0x7c]);
    expect(encodeTerminalKey(key("underscore"), NONE)).toEqual([0x5f]);
    expect(encodeTerminalKey(key("ctrl-c"), NONE)).toEqual([0x03]);
  });

  it("Ctrl 锁：退格送 BS，组合键不重复处理，Tab / Esc 保持原字节", () => {
    expect(encodeTerminalKey(key("backspace"), CTRL)).toEqual([0x08]);
    expect(encodeTerminalKey(key("ctrl-c"), CTRL)).toEqual([0x03]);
    expect(encodeTerminalKey(key("tab"), CTRL)).toEqual([0x09]);
    expect(encodeTerminalKey(key("escape"), CTRL)).toEqual([0x1b]);
    expect(encodeTerminalKey(TERMINAL_ENTER_KEY, CTRL)).toEqual([0x0d]);
  });

  it("Alt 锁按终端惯例加 ESC 前缀", () => {
    expect(encodeTerminalKey(key("tab"), ALT)).toEqual([0x1b, 0x09]);
    expect(encodeTerminalKey(key("escape"), ALT)).toEqual([0x1b, 0x1b]);
    expect(encodeTerminalKey(key("ctrl-c"), ALT)).toEqual([0x1b, 0x03]);
    expect(encodeTerminalKey(TERMINAL_ENTER_KEY, ALT)).toEqual([0x1b, 0x0d]);
  });

  it("修饰键自己切换，其他键消费掉修饰锁", () => {
    expect(nextModifiers(key("control"), NONE)).toEqual(CTRL);
    expect(nextModifiers(key("control"), CTRL)).toEqual(NONE);
    expect(nextModifiers(key("alternate"), CTRL)).toEqual({ ctrl: true, alt: true });
    expect(nextModifiers(key("tab"), { ctrl: true, alt: true })).toEqual(NONE);
  });

  it("DECCKM 应用光标模式下方向键改发 SS3，带修饰仍走 xterm CSI", () => {
    const application: TerminalModes = { ...DEFAULT_TERMINAL_MODES, applicationCursorKeys: true };
    expect(encodeTerminalArrow("up", NONE, application)).toEqual([0x1b, 0x4f, 0x41]);
    expect(encodeTerminalArrow("down", NONE, application)).toEqual([0x1b, 0x4f, 0x42]);
    expect(encodeTerminalArrow("right", NONE, application)).toEqual([0x1b, 0x4f, 0x43]);
    expect(encodeTerminalArrow("left", NONE, application)).toEqual([0x1b, 0x4f, 0x44]);
    expect(encodeTerminalArrow("up", CTRL, application)).toEqual([
      0x1b, 0x5b, 0x31, 0x3b, 0x35, 0x41,
    ]);
  });

  it("kitty 键盘协议下带修饰的 Tab / Enter / Esc / 退格走 CSI-u", () => {
    const kitty: TerminalModes = { applicationCursorKeys: false, kittyKeyboardFlags: 1 };
    expect(encodeTerminalKey(key("tab"), CTRL, kitty)).toEqual(ascii(`\x1b[9;5u`));
    expect(encodeTerminalKey(TERMINAL_ENTER_KEY, CTRL, kitty)).toEqual(ascii(`\x1b[13;5u`));
    expect(encodeTerminalKey(key("shift-tab"), NONE, kitty)).toEqual(ascii(`\x1b[9;2u`));
    expect(encodeTerminalKey(key("backspace"), CTRL, kitty)).toEqual(ascii(`\x1b[127;5u`));
    expect(encodeTerminalKey(key("escape"), ALT, kitty)).toEqual(ascii(`\x1b[27;3u`));
  });

  it("没开 kitty 时保留旧编码", () => {
    expect(encodeTerminalKey(key("tab"), CTRL)).toEqual([0x09]);
    expect(encodeTerminalKey(TERMINAL_ENTER_KEY, ALT)).toEqual([0x1b, 0x0d]);
    expect(encodeTerminalKey(key("shift-tab"), NONE)).toEqual([0x1b, 0x5b, 0x5a]);
  });

  it("方向键是 CSI 序列，Ctrl / Alt 走 xterm 修饰形式", () => {
    expect(encodeTerminalArrow("up", NONE)).toEqual([0x1b, 0x5b, 0x41]);
    expect(encodeTerminalArrow("down", NONE)).toEqual([0x1b, 0x5b, 0x42]);
    expect(encodeTerminalArrow("right", NONE)).toEqual([0x1b, 0x5b, 0x43]);
    expect(encodeTerminalArrow("left", NONE)).toEqual([0x1b, 0x5b, 0x44]);
    expect(encodeTerminalArrow("up", CTRL)).toEqual([0x1b, 0x5b, 0x31, 0x3b, 0x35, 0x41]);
    expect(encodeTerminalArrow("left", ALT)).toEqual([0x1b, 0x5b, 0x31, 0x3b, 0x33, 0x44]);
    expect(encodeTerminalArrow("down", { ctrl: true, alt: true })).toEqual([
      0x1b, 0x5b, 0x31, 0x3b, 0x37, 0x42,
    ]);
  });
});
