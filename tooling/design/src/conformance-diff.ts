import sharp from "sharp";

/**
 * Per-channel difference (0-255) above which a pixel counts as different in a conformance comparison. Absorbs antialiasing
 * and colour-space jitter between the board render and the implementation screenshot; matches the design-review
 * side-by-side script.
 */
export const PIXEL_TOLERANCE = 24;

export type ImageSize = { width: number; height: number };

export type ImageComparison = {
  /** Pixels that differ beyond the tolerance, plus every pixel only one of the two images covers. */
  pixels: number;
  /** Pixels of the common canvas: the larger width x the larger height. */
  total: number;
  ratio: number;
  boardSize: ImageSize;
  implementationSize: ImageSize;
  /** PNG of the common canvas: differing pixels in red over a faded grey copy of the board. */
  highlight: Buffer;
};

type Raw = { data: Buffer; width: number; height: number };

async function raw(png: Buffer): Promise<Raw> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const HIGHLIGHT = [230, 20, 60, 255] as const;

/**
 * Compares a board render with an implementation screenshot, both top-left aligned on a canvas as large as the larger of
 * the two in each dimension. Area only one image covers counts as different, so a size mismatch shows up in the ratio.
 */
export async function compareImages(
  boardPng: Buffer,
  implementationPng: Buffer,
  tolerance = PIXEL_TOLERANCE,
): Promise<ImageComparison> {
  const [board, implementation] = await Promise.all([raw(boardPng), raw(implementationPng)]);
  const width = Math.max(board.width, implementation.width);
  const height = Math.max(board.height, implementation.height);
  const out = Buffer.alloc(width * height * 4);
  let pixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      const inBoard = x < board.width && y < board.height;
      const inImplementation = x < implementation.width && y < implementation.height;
      const a = (y * board.width + x) * 4;
      const b = (y * implementation.width + x) * 4;
      let differs = !inBoard || !inImplementation;
      if (!differs) {
        for (let channel = 0; channel < 4; channel++) {
          const delta = Math.abs(board.data[a + channel]! - implementation.data[b + channel]!);
          if (delta > tolerance) {
            differs = true;
            break;
          }
        }
      }
      if (differs) {
        pixels += 1;
        out.set(HIGHLIGHT, target);
      } else {
        const grey = Math.round(
          (board.data[a]! * 0.3 + board.data[a + 1]! * 0.59 + board.data[a + 2]! * 0.11) * 0.35 +
            165,
        );
        out.set([grey, grey, grey, 255], target);
      }
    }
  }
  const total = width * height;
  const highlight = await sharp(out, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
  return {
    pixels,
    total,
    ratio: total === 0 ? 0 : pixels / total,
    boardSize: { width: board.width, height: board.height },
    implementationSize: { width: implementation.width, height: implementation.height },
    highlight,
  };
}

const GAP = 16;
const BACKDROP = { r: 128, g: 128, b: 128, alpha: 1 };

/** Board, implementation and diff highlight next to each other, left to right, on a grey backdrop. */
export async function sideBySide(images: [Buffer, Buffer, Buffer]): Promise<Buffer> {
  const sizes = await Promise.all(images.map((image) => sharp(image).metadata()));
  let left = GAP;
  const composite = images.map((input, index) => {
    const placed = { input, left, top: GAP };
    left += (sizes[index]?.width ?? 0) + GAP;
    return placed;
  });
  const height = Math.max(...sizes.map((size) => size.height ?? 0)) + 2 * GAP;
  return sharp({ create: { width: left, height, channels: 4, background: BACKDROP } })
    .composite(composite)
    .png()
    .toBuffer();
}
