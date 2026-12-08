import { describe, expect, test } from "vitest";

import { legacyControlKeys } from "./terminal-keys.ts";

// Expected bytes measured on iPad simulator: pressing ctrl-c / ctrl-a / ctrl-d on a hardware keyboard yielded ESC[3;5u, ESC[1;5u, ESC[4;5u at the probe.

const bytes = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

describe("iPad 硬件键盘 ctrl 组合键", () => {
  test("ESC[3;5u 还原成 ctrl-c（0x03），ctrl-a、ctrl-d 同理", () => {
    expect(legacyControlKeys(bytes("\x1b[3;5u"))).toEqual([0x03]);
    expect(legacyControlKeys(bytes("ab\x1b[1;5u\x1b[4;5u"))).toEqual([0x61, 0x62, 0x01, 0x04]);
  });

  test("普通字节、方向键和真正的 CSI-u 键码原样保留", () => {
    expect(legacyControlKeys([0xe4, 0xb8, 0xad])).toEqual([0xe4, 0xb8, 0xad]);
    expect(legacyControlKeys(bytes("\x1b[A"))).toEqual(bytes("\x1b[A"));
    expect(legacyControlKeys(bytes("\x1b[99;5u"))).toEqual(bytes("\x1b[99;5u"));
    expect(legacyControlKeys(bytes("\x1b[3;3u"))).toEqual(bytes("\x1b[3;3u"));
  });

  test("ctrl+Tab、ctrl+Enter、ctrl+Esc 的 CSI-u（kitty 键码 9、13、27）原样保留，不丢 ctrl", () => {
    expect(legacyControlKeys(bytes("\x1b[9;5u"))).toEqual(bytes("\x1b[9;5u"));
    expect(legacyControlKeys(bytes("\x1b[13;5u"))).toEqual(bytes("\x1b[13;5u"));
    expect(legacyControlKeys(bytes("\x1b[27;5u"))).toEqual(bytes("\x1b[27;5u"));
  });
});
