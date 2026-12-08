import { beforeAll, describe, expect, it } from "vitest";

import { createInputEncoders } from "./input.ts";
import type { MouseEncoder, MouseInput, MouseModes } from "./mouse.ts";
import { loadVtModule, vtWasmPath } from "./node.ts";

// Expected bytes are known literals from xterm mouse reporting specs (X10 / SGR 1006 / URXVT 1015), not derived from the implementation.
// Coordinates are cell-based: CSS pixels with cellWidth 8 and cellHeight 16, so (x, y) = (col*8+1, row*16+1) lands in cell (col, row).
const available = vtWasmPath() !== undefined || process.env.CI !== undefined;
let mouse: MouseEncoder;

const sgr: MouseModes = { tracking: "normal", format: "sgr", cols: 80, rows: 24 };
const at = (col: number, row: number) => ({
  x: col * 8 + 1,
  y: row * 16 + 1,
  cellWidth: 8,
  cellHeight: 16,
});
const press = (col: number, row: number, extra: Partial<MouseInput> = {}): MouseInput => ({
  action: "press",
  button: "left",
  mods: 0,
  ...at(col, row),
  ...extra,
});
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe.skipIf(!available)("主线程鼠标上报编码（SIGO-288）", () => {
  beforeAll(async () => {
    ({ mouse } = await createInputEncoders(await loadVtModule()));
  });

  it("SGR：左键按下 CSI < 0;列;行 M，松开小写 m（1 起的坐标）", () => {
    expect(text(mouse.encode(press(2, 3), sgr))).toBe("\x1b[<0;3;4M");
    expect(text(mouse.encode(press(2, 3, { action: "release" }), sgr))).toBe("\x1b[<0;3;4m");
  });

  it("SGR：右键 2、中键 1、滚轮上 64、滚轮下 65；Ctrl 加 16", () => {
    expect(text(mouse.encode(press(0, 0, { button: "right" }), sgr))).toBe("\x1b[<2;1;1M");
    expect(text(mouse.encode(press(0, 0, { button: "middle" }), sgr))).toBe("\x1b[<1;1;1M");
    expect(text(mouse.encode(press(0, 0, { button: "wheelUp" }), sgr))).toBe("\x1b[<64;1;1M");
    expect(text(mouse.encode(press(0, 0, { button: "wheelDown" }), sgr))).toBe("\x1b[<65;1;1M");
    expect(text(mouse.encode(press(0, 0, { mods: 2 }), sgr))).toBe("\x1b[<16;1;1M");
  });

  it("X10 格式：CSI M 后三个字节 32+按钮、32+列、32+行", () => {
    const bytes = mouse.encode(press(0, 0), { ...sgr, format: "x10" });
    expect([...bytes]).toEqual([0x1b, 0x5b, 0x4d, 32, 33, 33]);
  });

  it("URXVT 格式：CSI 32+按钮;列;行 M", () => {
    expect(text(mouse.encode(press(4, 1), { ...sgr, format: "urxvt" }))).toBe("\x1b[32;5;2M");
  });

  it("没开上报不出字节；普通模式不报移动，any 模式报（无按键 35 = 32+3）", () => {
    expect(mouse.encode(press(1, 1), { ...sgr, tracking: "none" }).byteLength).toBe(0);
    const move: MouseInput = { action: "motion", mods: 0, ...at(1, 1) };
    expect(mouse.encode(move, sgr).byteLength).toBe(0);
    expect(text(mouse.encode(move, { ...sgr, tracking: "any" }))).toBe("\x1b[<35;2;2M");
  });

  it("按住左键拖动：button 模式报 32+0（移动标志）", () => {
    const drag: MouseInput = { action: "motion", button: "left", mods: 0, ...at(5, 2) };
    expect(text(mouse.encode(drag, { ...sgr, tracking: "button" }))).toBe("\x1b[<32;6;3M");
  });
});
