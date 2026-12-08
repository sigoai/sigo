import { describe, expect, it } from "vitest";

import { INFO, INFO_WORDS, KEY_FLAGS, modeBit, type TrackedMode } from "./layout.ts";
import { frameMode, keyModesFromInfo, mouseModesFromInfo } from "./modes.ts";

// Expected values are written directly from DEC mode definitions (1 -> cursor keys, 1006 -> SGR, etc.); info is packed per layout slot format.
function info(modes: readonly TrackedMode[], extra: { kitty?: number; keyFlags?: number } = {}) {
  const words = new Uint32Array(INFO_WORDS);
  words[INFO.modes] = modes.reduce((bits, mode) => bits | modeBit(mode), 0);
  words[INFO.kitty] = extra.kitty ?? 0;
  words[INFO.keyFlags] = extra.keyFlags ?? 0;
  return words;
}

describe("模式位解码", () => {
  it("frameMode 只认打开的模式", () => {
    const words = info([2004, 25]);
    expect([frameMode(words, 2004), frameMode(words, 25), frameMode(words, 1)]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("按键模式：DECCKM、DECNKM、kitty 标志、modifyOtherKeys 与 1035/1036/67", () => {
    expect(
      keyModesFromInfo(info([1, 66, 67, 1036], { kitty: 5, keyFlags: KEY_FLAGS.modifyOtherKeys2 })),
    ).toEqual({
      cursorKeys: true,
      keypad: true,
      kittyFlags: 5,
      modifyOtherKeys2: true,
      altEscPrefix: true,
      backarrow: true,
      ignoreKeypadWithNumlock: false,
    });
    expect(keyModesFromInfo(info([1035]))).toEqual({
      cursorKeys: false,
      keypad: false,
      kittyFlags: 0,
      modifyOtherKeys2: false,
      altEscPrefix: false,
      backarrow: false,
      ignoreKeypadWithNumlock: true,
    });
  });

  it("鼠标模式：上报取最宽的追踪，格式按 1016 > 1006 > 1015 > 1005", () => {
    expect(mouseModesFromInfo(info([]), 80, 24)).toEqual({
      tracking: "none",
      format: "x10",
      cols: 80,
      rows: 24,
    });
    expect(mouseModesFromInfo(info([9]), 1, 1)).toMatchObject({ tracking: "x10" });
    expect(mouseModesFromInfo(info([1000, 1005]), 1, 1)).toMatchObject({
      tracking: "normal",
      format: "utf8",
    });
    expect(mouseModesFromInfo(info([1000, 1002, 1015, 1005]), 1, 1)).toMatchObject({
      tracking: "button",
      format: "urxvt",
    });
    expect(mouseModesFromInfo(info([1002, 1003, 1006, 1015]), 1, 1)).toMatchObject({
      tracking: "any",
      format: "sgr",
    });
    expect(mouseModesFromInfo(info([1000, 1016, 1006]), 1, 1)).toMatchObject({
      format: "sgrPixels",
    });
  });
});
