import { inflateSync } from "node:zlib";

/** One filter selected per row. On equal Paeth distances, tie-break in left, up, upper-left order. */
const predictors = [
  () => 0,
  (left: number) => left,
  (_left: number, up: number) => up,
  (left: number, up: number) => (left + up) >> 1,
  (left: number, up: number, corner: number) => {
    const estimate = left + up - corner;
    const a = Math.abs(estimate - left);
    const b = Math.abs(estimate - up);
    const c = Math.abs(estimate - corner);
    return a <= b && a <= c ? left : b <= c ? up : corner;
  },
] as const;

/** Minimal PNG decoder: 8-bit RGB / RGBA, non-interlaced (as produced by Chromium screenshots). */
export function decodePng(png: Buffer) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const data: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const chunk = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      channels = chunk[9] === 2 ? 3 : 4;
    } else if (type === "IDAT") data.push(chunk);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const input = y * (stride + 1);
    if (raw[input] === 0) {
      raw.copy(pixels, row, input + 1, input + 1 + stride);
      continue;
    }
    const predict = predictors[raw[input] ?? 0] ?? predictors[0];
    for (let x = 0; x < stride; x++) {
      const i = row + x;
      const left = x >= channels ? (pixels[i - channels] ?? 0) : 0;
      const up = y > 0 ? (pixels[i - stride] ?? 0) : 0;
      const corner = x >= channels && y > 0 ? (pixels[i - stride - channels] ?? 0) : 0;
      pixels[i] = ((raw[input + x + 1] ?? 0) + predict(left, up, corner)) & 0xff;
    }
  }
  const at = (x: number, y: number) => {
    const index = (y * width + x) * channels;
    return [pixels[index] ?? 0, pixels[index + 1] ?? 0, pixels[index + 2] ?? 0] as const;
  };
  return { width, height, at };
}
