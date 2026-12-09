import { describe, expect, it, vi } from "vitest";

import { inputEncoders, keyEncoder as encoder } from "./input.ts";

// Expected bytes are known literals from terminal specs (legacy xterm encoding, DECCKM, kitty keyboard protocol CSI u), not derived from the implementation.
const legacy = { cursorKeys: false, keypad: false, kittyFlags: 0 };
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("主线程按键编码（SIGO-285）", () => {
  it("可打印字符原样、回车 0d、Ctrl+C 03、Backspace 7f", () => {
    expect(hex(encoder.encode({ action: "press", code: "KeyA", mods: 0, text: "a" }, legacy))).toBe(
      "61",
    );
    expect(hex(encoder.encode({ action: "press", code: "Enter", mods: 0, text: "" }, legacy))).toBe(
      "0d",
    );
    expect(hex(encoder.encode({ action: "press", code: "KeyC", mods: 2, text: "" }, legacy))).toBe(
      "03",
    );
    expect(
      hex(encoder.encode({ action: "press", code: "Backspace", mods: 0, text: "" }, legacy)),
    ).toBe("7f");
  });

  it("modifyOtherKeys 2 级：Ctrl+1 发 CSI 27;5;49 ~（关时只是 1）；DECBKM 下 Backspace 发 0x08", () => {
    const chord = { action: "press", code: "Digit1", mods: 2, text: "1" } as const;
    expect(hex(encoder.encode(chord, legacy))).toBe("31");
    expect(hex(encoder.encode(chord, { ...legacy, modifyOtherKeys2: true }))).toBe(
      Buffer.from("\x1b[27;5;49~").toString("hex"),
    );
    const backspace = { action: "press", code: "Backspace", mods: 0, text: "" } as const;
    expect(hex(encoder.encode(backspace, { ...legacy, backarrow: true }))).toBe("08");
  });

  it("DEC 1036 关时 Alt 组合不加 ESC 前缀", () => {
    const alt = { action: "press", code: "KeyB", mods: 4, text: "b" } as const;
    expect(hex(encoder.encode(alt, legacy))).toBe("1b62");
    expect(hex(encoder.encode(alt, { ...legacy, altEscPrefix: false }))).not.toBe("1b62");
  });

  it("方向键跟随光标键模式：普通 ESC [ A，应用模式 ESC O A", () => {
    const up = { action: "press", code: "ArrowUp", mods: 0, text: "" } as const;
    expect(hex(encoder.encode(up, legacy))).toBe("1b5b41");
    expect(hex(encoder.encode(up, { ...legacy, cursorKeys: true }))).toBe("1b4f41");
  });

  it("Alt 组合按 ESC 前缀；kitty 消歧（flags 1）下 Ctrl+C 是 CSI 99;5u", () => {
    expect(hex(encoder.encode({ action: "press", code: "KeyB", mods: 4, text: "" }, legacy))).toBe(
      "1b62",
    );
    expect(
      Buffer.from(
        encoder.encode(
          { action: "press", code: "KeyC", mods: 2, text: "" },
          { ...legacy, kittyFlags: 1 },
        ),
      ).toString("latin1"),
    ).toBe("\x1b[99;5u");
  });

  it("传统模式下松开不产生字节；中文文字按 UTF-8", () => {
    expect(
      encoder.encode({ action: "release", code: "KeyA", mods: 0, text: "" }, legacy),
    ).toHaveLength(0);
    expect(
      hex(encoder.encode({ action: "press", code: "KeyN", mods: 0, text: "你" }, legacy)),
    ).toBe("e4bda0");
  });
});

describe("main-thread input encoders without wasm (ADR-0047)", () => {
  it("encodes keys and mouse reports while WebAssembly is unavailable", () => {
    vi.stubGlobal("WebAssembly", undefined);
    try {
      const keys = inputEncoders.keys.encode(
        { action: "press", code: "ArrowUp", mods: 0, text: "" },
        { cursorKeys: true, keypad: false, kittyFlags: 0 },
      );
      const mouse = inputEncoders.mouse.encode(
        { action: "press", button: "left", mods: 0, x: 1, y: 1, cellWidth: 8, cellHeight: 16 },
        { tracking: "normal", format: "sgr", cols: 80, rows: 24 },
      );
      expect(hex(keys)).toBe("1b4f41");
      expect(new TextDecoder().decode(mouse)).toBe("\x1b[<0;1;1M");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
