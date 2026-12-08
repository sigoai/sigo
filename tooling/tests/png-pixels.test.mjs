import { expect, it } from "vitest";

import { decodePng } from "./png-pixels.ts";

// Two encoded 3x5 images using None, Sub, Up, Average, and Paeth filters per row; RGBA alpha differs per cell.
const samples = [
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAAFCAIAAAAPE8H1AAAAPUlEQVR4nAEyAM3/AAoLDDI8Wvr05wEFQ2OymZxfcXMCJgEKpbsi+9C/A2b0p8JzoeGM3AS7ACCmp1dMf+v2rBYwSaIy7wAAAABJRU5ErkJggg==",
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAAFCAYAAACAcVaiAAAATElEQVR4nAFBAL7/AAoLDIIyPFqD+vTnhAEFQ2ODspmcAV9xcwECJgEKAaW7IgH70L8BA2b0p0PCc6EB4YzcAQS7ACABpqdXAUx/6wEOdRiJi32p6AAAAABJRU5ErkJggg==",
];
const expected = [
  [
    [10, 11, 12],
    [50, 60, 90],
    [250, 244, 231],
  ],
  [
    [5, 67, 99],
    [183, 220, 255],
    [22, 77, 114],
  ],
  [
    [43, 68, 109],
    [92, 151, 33],
    [17, 29, 49],
  ],
  [
    [123, 22, 221],
    [45, 201, 32],
    [0, 255, 4],
  ],
  [
    [54, 22, 253],
    [211, 112, 119],
    [31, 72, 98],
  ],
];

it.each(samples)("逐像素还原五种滤波，并保留正确的 RGB 通道位置", (encoded) => {
  const image = decodePng(Buffer.from(encoded, "base64"));
  expect([image.width, image.height]).toEqual([3, 5]);
  for (const [y, row] of expected.entries())
    for (const [x, rgb] of row.entries()) expect(image.at(x, y)).toEqual(rgb);
});
