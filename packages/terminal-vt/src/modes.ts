// Mode bit decoding for screen SAB info array (ADR-0028): shared by the main-thread screen model and test models; key and mouse encoders read terminal modes from here.
// React-free, reads only the layout slot format.
import type { KeyModes } from "./input.ts";
import { INFO, KEY_FLAGS, modeBit, type TrackedMode } from "./layout.ts";
import type { MouseModes } from "./mouse.ts";

type Info = ArrayLike<number>;

/** Whether a given DEC private mode is enabled in info. */
export function frameMode(info: Info, mode: TrackedMode): boolean {
  return ((info[INFO.modes] ?? 0) & modeBit(mode)) !== 0;
}

/** Terminal modes required for key encoding. */
export function keyModesFromInfo(info: Info): KeyModes {
  return {
    cursorKeys: frameMode(info, 1),
    keypad: frameMode(info, 66),
    kittyFlags: info[INFO.kitty] ?? 0,
    modifyOtherKeys2: ((info[INFO.keyFlags] ?? 0) & KEY_FLAGS.modifyOtherKeys2) !== 0,
    altEscPrefix: frameMode(info, 1036),
    backarrow: frameMode(info, 67),
    ignoreKeypadWithNumlock: frameMode(info, 1035),
  };
}

/**
 * Mouse reporting tracking mode and format. Ghostty tracks format as a single field (last enabled wins);
 * the SAB only stores individual mode flags, so when multiple are set we prioritize 1016 > 1006 > 1015 > 1005 (apps normally enable only one).
 */
export function mouseModesFromInfo(info: Info, cols: number, rows: number): MouseModes {
  const on = (mode: TrackedMode) => frameMode(info, mode);
  const tracking = on(1003)
    ? "any"
    : on(1002)
      ? "button"
      : on(1000)
        ? "normal"
        : on(9)
          ? "x10"
          : "none";
  const format = on(1016)
    ? "sgrPixels"
    : on(1006)
      ? "sgr"
      : on(1015)
        ? "urxvt"
        : on(1005)
          ? "utf8"
          : "x10";
  return { tracking, format, cols, rows };
}
