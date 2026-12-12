import { describe, expect, it } from "vitest";

import { DEFAULT_TERMINAL_MODES, decodeTerminalModes } from "./terminalModes.ts";

describe("decodeTerminalModes", () => {
  it("accepts the modes reported by the native terminal view", () => {
    expect(
      decodeTerminalModes({
        alternateScreen: true,
        bracketedPaste: true,
        applicationCursorKeys: false,
        kittyKeyboardFlags: 31,
      }),
    ).toEqual({
      alternateScreen: true,
      bracketedPaste: true,
      applicationCursorKeys: false,
      kittyKeyboardFlags: 31,
    });
  });

  it("starts from the primary screen with every input mode off", () => {
    expect(DEFAULT_TERMINAL_MODES).toEqual({
      alternateScreen: false,
      bracketedPaste: false,
      applicationCursorKeys: false,
      kittyKeyboardFlags: 0,
    });
  });

  it.each([
    ["a missing field", { alternateScreen: true, bracketedPaste: false, kittyKeyboardFlags: 0 }],
    [
      "kitty flags outside one byte",
      {
        alternateScreen: false,
        bracketedPaste: false,
        applicationCursorKeys: false,
        kittyKeyboardFlags: 256,
      },
    ],
    [
      "a non-boolean mode",
      {
        alternateScreen: 1,
        bracketedPaste: false,
        applicationCursorKeys: false,
        kittyKeyboardFlags: 0,
      },
    ],
    ["no payload", undefined],
  ])("rejects %s", (_name, payload) => {
    expect(decodeTerminalModes(payload)).toBeUndefined();
  });
});
