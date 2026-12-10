import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import sharp from "sharp";

import { renderPngs, type RenderTarget } from "./render-shots.ts";

/**
 * Double-render comparison: renders every target twice, in two separate browser passes that each expand the board again,
 * and compares the PNGs pixel by pixel. Any difference means the image depends on timing, randomness, or the host rather than
 * on the board source and state, and the render cannot serve as a reference image.
 */
export type RenderDifference = { target: RenderTarget; pixels: number; total: number };

export type RenderTwiceResult = { rendered: number; differences: RenderDifference[] };

/** Number of pixels whose RGBA differs; images of different sizes count every pixel of the larger one. */
export async function differingPixels(
  a: Buffer,
  b: Buffer,
): Promise<{ pixels: number; total: number }> {
  if (a.equals(b)) {
    const { width, height } = await sharp(a).metadata();
    return { pixels: 0, total: (width ?? 0) * (height ?? 0) };
  }
  const [left, right] = await Promise.all(
    [a, b].map((png) => sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })),
  );
  const total = Math.max(
    left!.info.width * left!.info.height,
    right!.info.width * right!.info.height,
  );
  if (left!.info.width !== right!.info.width || left!.info.height !== right!.info.height) {
    return { pixels: total, total };
  }
  let pixels = 0;
  for (let offset = 0; offset < left!.data.length; offset += 4) {
    if (left!.data.readUInt32BE(offset) !== right!.data.readUInt32BE(offset)) pixels += 1;
  }
  return { pixels, total };
}

const keyOf = (target: RenderTarget) => `${target.board.name}/${target.shot.file}`;

/**
 * Renders `targets` twice and reports every target whose two PNGs differ. With `out`, both images of each differing target are
 * written to `<out>/<board>/<file>.first.png` and `.second.png` for inspection.
 */
export async function renderTwice(
  root: string,
  targets: RenderTarget[],
  options: { out?: string } = {},
): Promise<RenderTwiceResult> {
  const passes = [new Map<string, Buffer>(), new Map<string, Buffer>()] as const;
  for (const pass of passes) {
    await renderPngs(root, targets, (target, png) => pass.set(keyOf(target), png));
  }
  const differences: RenderDifference[] = [];
  for (const target of targets) {
    const first = passes[0].get(keyOf(target))!;
    const second = passes[1].get(keyOf(target))!;
    const { pixels, total } = await differingPixels(first, second);
    if (pixels === 0) continue;
    differences.push({ target, pixels, total });
    if (options.out !== undefined) {
      const base = join(options.out, target.board.name, target.shot.file.replace(/\.png$/, ""));
      mkdirSync(dirname(base), { recursive: true });
      writeFileSync(`${base}.first.png`, first);
      writeFileSync(`${base}.second.png`, second);
    }
  }
  return { rendered: targets.length, differences };
}
