import { describe, expect, test } from "vitest";

import { terminalTheme } from "./terminal-appearance.ts";

describe("terminalTheme", () => {
  test("调色板的 16 色按 SGR 30–37、90–97 的顺序落到主题槽位，光标同前景色", () => {
    const ansi = [
      "#000000",
      "#110000",
      "#002200",
      "#333300",
      "#000044",
      "#550055",
      "#006666",
      "#777777",
      "#888888",
      "#990000",
      "#00aa00",
      "#bbbb00",
      "#0000cc",
      "#dd00dd",
      "#00eeee",
      "#ffffff",
    ] as const;
    expect(
      terminalTheme({ background: "#0a0a0a", foreground: "#fafafa", dim: "#555555", ansi }),
    ).toEqual({
      background: "#0a0a0a",
      foreground: "#fafafa",
      cursor: "#fafafa",
      black: "#000000",
      red: "#110000",
      green: "#002200",
      yellow: "#333300",
      blue: "#000044",
      magenta: "#550055",
      cyan: "#006666",
      white: "#777777",
      brightBlack: "#888888",
      brightRed: "#990000",
      brightGreen: "#00aa00",
      brightYellow: "#bbbb00",
      brightBlue: "#0000cc",
      brightMagenta: "#dd00dd",
      brightCyan: "#00eeee",
      brightWhite: "#ffffff",
    });
  });
});
