import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

import type { Page } from "@playwright/test";

import { decodePng } from "./png-pixels.ts";

// Shared pieces for SIGO-353 kitty answer acceptance (local and Relay specs).

/** Probe that asks what `kitten icat` asks first and prints `kitty-answers=<n> window=<w>x<h>` (see kitty-probe.py). */
export const kittyProbe: string = fileURLToPath(new URL("./kitty-probe.py", import.meta.url));

/** `kitten` from `SIGO_TEST_KITTEN`, the macOS app bundle, or PATH; undefined when kitty is not installed. */
export const kitten: string | undefined = [
  process.env.SIGO_TEST_KITTEN,
  "/Applications/kitty.app/Contents/MacOS/kitten",
  ...(process.env.PATH ?? "").split(":").map((dir) => join(dir, "kitten")),
].find((path): path is string => !!path && existsSync(path));

/** A solid magenta PNG (8-bit RGB), encoded here so the expected pixels come from the test, not from the app. */
export function magentaPng(size: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.of(0), Buffer.alloc(size * 3, Buffer.of(255, 0, 255))]);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Kitty's first row and column diacritics (rowcolumn-diacritics.txt): the index is the encoded number. */
const DIACRITICS = ["\u0305", "\u030D", "\u030E", "\u0310", "\u0312", "\u033D", "\u033E", "\u033F"];

/**
 * A preview the way Claude Code draws it: a square magenta PNG with a virtual placement (`id` from 1 to 255), then `cols` x `rows`
 * (at most 8 each) Unicode placeholder cells that say where it shows.
 */
export function placeholderPreview(id: number, cols: number, rows: number): string {
  const png = magentaPng(64).toString("base64");
  const lines = DIACRITICS.slice(0, rows).map(
    (row) =>
      `\x1b[38;2;0;0;${id}m${DIACRITICS.slice(0, cols)
        .map((col) => `\u{10EEEE}${row}${col}`)
        .join("")}\x1b[39m\r\n`,
  );
  return `\x1b_Ga=T,U=1,i=${id},f=100,c=${cols},r=${rows},q=2;${png}\x1b\\${lines.join("")}`;
}

const isMagenta = ([r, g, b]: readonly [number, number, number]) => r > 230 && g < 30 && b > 230;

/** Top edge and height of the painted magenta area on the page, or undefined when none is painted. */
export async function magentaArea(
  page: Page,
): Promise<{ top: number; height: number } | undefined> {
  return magentaAreaIn(await page.screenshot());
}

/** {@link magentaArea} of a PNG screenshot. */
export function magentaAreaIn(png: Buffer): { top: number; height: number } | undefined {
  const shot = decodePng(png);
  let [top, bottom] = [Infinity, -1];
  for (let y = 0; y < shot.height; y++)
    for (let x = 0; x < shot.width; x += 2)
      if (isMagenta(shot.at(x, y))) {
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        break;
      }
  return bottom < 0 ? undefined : { top, height: bottom - top + 1 };
}
