import { beforeAll, describe, expect, it } from "vitest";

import { INFO, decodePlacements } from "./layout.ts";
import { loadVtModule, vtWasmPath } from "./node.ts";
import { createVtRuntime, type VtRuntime, type VtTerminal } from "./vt.ts";

// Kitty graphics on the local VT (SIGO-304). Expected values come from the kitty graphics protocol and literal fixtures
// (pixel bytes, cell arithmetic), not from the implementation.
const available = vtWasmPath() !== undefined || process.env.CI !== undefined;
const encoder = new TextEncoder();
let runtime: VtRuntime;

/** 2x1 RGBA PNG: opaque red, then green at alpha 128 (built with zlib, see the commit for the generator). */
const PNG_2X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4nGP4z8DwHwgbABB5A359Y87XAAAAAElFTkSuQmCC";
/** 2x2 raw RGBA (f=32): red, green / blue, white, all opaque. */
const RGBA_2X2 = new Uint8Array([
  255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
]);

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function apc(control: string, payload = ""): string {
  return `\x1b_G${control};${payload}\x1b\\`;
}

function terminal(): VtTerminal {
  const vt = runtime.createTerminal(80, 24, 1000);
  vt.setCellSize(10, 20);
  return vt;
}

function feed(vt: VtTerminal, text: string) {
  vt.write(encoder.encode(text));
}

function placements(vt: VtTerminal) {
  const frame = vt.capture(true);
  return decodePlacements(frame.placements, frame.info[INFO.placements] ?? 0);
}

describe.skipIf(!available)("kitty graphics", () => {
  beforeAll(async () => {
    runtime = await createVtRuntime(await loadVtModule());
  });

  it("stores a directly transmitted RGBA image and places it at the cursor", () => {
    const vt = terminal();
    feed(vt, "\x1b[3;5H");
    feed(vt, apc("a=T,f=32,s=2,v=2,i=7,q=2", base64(RGBA_2X2)));
    const [placement, ...rest] = placements(vt);
    expect(rest).toEqual([]);
    expect(placement).toMatchObject({
      image: 7,
      col: 4,
      row: 2,
      width: 2,
      height: 2,
      sourceX: 0,
      sourceY: 0,
      sourceWidth: 2,
      sourceHeight: 2,
      imageWidth: 2,
      imageHeight: 2,
      gridRows: 1,
      z: 0,
    });
    const image = vt.image(7);
    expect(image).toMatchObject({ id: 7, width: 2, height: 2, imageWidth: 2, imageHeight: 2 });
    expect(Array.from(image?.rgba ?? [])).toEqual(Array.from(RGBA_2X2));
    expect(image?.generation).toBe(placement?.generation);
    vt.free();
  });

  it("decodes PNG payloads inside wasm", () => {
    const vt = terminal();
    feed(vt, apc("a=T,f=100,i=9,q=2", PNG_2X1));
    expect(placements(vt)).toHaveLength(1);
    const image = vt.image(9);
    expect(image).toMatchObject({ width: 2, height: 1 });
    expect(Array.from(image?.rgba ?? [])).toEqual([255, 0, 0, 255, 0, 255, 0, 128]);
    vt.free();
  });

  it("sizes cell-spanning placements from the cell size given to the VT", () => {
    const vt = terminal();
    feed(vt, apc("a=T,f=32,s=2,v=2,i=1,c=4,r=2,q=2", base64(RGBA_2X2)));
    expect(placements(vt)[0]).toMatchObject({ width: 40, height: 40, gridRows: 2 });
    vt.setCellSize(20, 40);
    expect(placements(vt)[0]).toMatchObject({ width: 80, height: 80, gridRows: 2 });
    vt.free();
  });

  it("moves placements up with scrolled output and keeps them in history", () => {
    const vt = terminal();
    feed(vt, apc("a=T,f=32,s=2,v=2,i=3,C=1,q=2", base64(RGBA_2X2)));
    expect(placements(vt)[0]?.row).toBe(0);
    // Cursor stays on row 0 (C=1); 23 line feeds reach the last row, 7 more scroll the screen up by 7.
    feed(vt, "\n".repeat(30));
    expect(placements(vt)[0]?.row).toBe(-7);
    vt.free();
  });

  it("follows the active screen and deletes", () => {
    const vt = terminal();
    feed(vt, apc("a=T,f=32,s=2,v=2,i=4,q=2", base64(RGBA_2X2)));
    feed(vt, "\x1b[?1049h");
    expect(placements(vt)).toEqual([]);
    feed(vt, "\x1b[?1049l");
    expect(placements(vt)).toHaveLength(1);
    feed(vt, apc("a=d,d=A,q=2"));
    expect(placements(vt)).toEqual([]);
    expect(vt.image(4)).toBeUndefined();
    vt.free();
  });

  it("ignores file, temporary file, and shared memory transmissions", () => {
    const vt = terminal();
    const path = base64(encoder.encode("/etc/hosts"));
    for (const medium of ["f", "t", "s"]) feed(vt, apc(`a=T,t=${medium},f=100,i=5,q=2`, path));
    expect(placements(vt)).toEqual([]);
    expect(vt.image(5)).toBeUndefined();
    vt.free();
  });

  it("subsamples images beyond the export limits by an integer step", () => {
    const vt = terminal();
    const width = 4100;
    const pixels = new Uint8Array(width * 4).fill(200);
    feed(vt, apc(`a=T,f=32,s=${width},v=1,i=6,q=2`, base64(pixels)));
    const image = vt.image(6);
    // Step 2 is the smallest integer step that brings 4100 px under the 4096 px side limit.
    expect(image).toMatchObject({ width: 2050, height: 1, imageWidth: 4100, imageHeight: 1 });
    vt.free();
  });

  it("buffers a kitty APC payload split across writes (SIGO-527 review)", () => {
    const decoder = new TextDecoder();
    const whole = "\x1b_Ga=q,f=24,s=1,v=1,S=3,i=1;MTIz\x1b\\";
    const answer = (chunks: readonly string[]) => {
      const vt = terminal();
      for (const chunk of chunks) feed(vt, chunk);
      const answers = vt.takeAnswers().map((bytes) => decoder.decode(bytes));
      vt.free();
      return answers;
    };
    // The kitty protocol answers a valid 1x1 RGB query (3 bytes "123") with OK, however the bytes arrive.
    const ok = ["\x1b_Gi=1;OK\x1b\\"];
    expect(answer([whole])).toEqual(ok);
    expect(answer(["\x1b_Ga=q,f=24,s=1,v=1,S=3,i=1", ";MTIz", "\x1b\\"])).toEqual(ok);
    // Byte at a time: every split point, including between ESC and the backslash of the terminator.
    expect(answer(Array.from(encoder.encode(whole), (byte) => String.fromCharCode(byte)))).toEqual(
      ok,
    );
  });

  it("keeps kitty query answers for upstream and drops every other local answer (SIGO-353)", () => {
    const vt = terminal();
    const decoder = new TextDecoder();
    // kitten icat's support probe: a 1x1 RGB query with an id; the kitty protocol answers `i=31;OK`.
    feed(vt, apc("i=31,s=1,v=1,a=q,t=d,f=24", "AAAA"));
    expect(vt.takeAnswers().map((answer) => decoder.decode(answer))).toEqual([
      "\x1b_Gi=31;OK\x1b\\",
    ]);
    // Drained: nothing is answered twice.
    expect(vt.takeAnswers()).toEqual([]);
    // Core answers DA1, DSR, and pixel-size queries itself, so the local VT keeps none of those.
    feed(vt, "\x1b[c\x1b[6n\x1b[14t\x1b[16t\x1b[?7$p");
    expect(vt.takeAnswers()).toEqual([]);
    // q=2 asks for no answer at all; a failing transmission without quiet mode answers with an error.
    feed(vt, apc("a=T,f=32,s=2,v=2,i=7,q=2", base64(RGBA_2X2)));
    expect(vt.takeAnswers()).toEqual([]);
    feed(vt, apc("a=T,f=32,s=9,v=9,i=8", base64(RGBA_2X2)));
    const [error, ...rest] = vt.takeAnswers().map((answer) => decoder.decode(answer));
    expect(rest).toEqual([]);
    expect(error?.startsWith("\x1b_Gi=8;E")).toBe(true);
    expect(error?.endsWith("\x1b\\")).toBe(true);
    vt.free();
  });
});
