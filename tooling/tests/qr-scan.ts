import type { Locator } from "@playwright/test";
import jsqr from "jsqr";

// Decode the rendered QR SVG just like a phone camera: extract dark modules, scale by pixel, add a quiet zone, and pass to jsQR,
// without reading link text from the page (shared by desktop and local browser "Add phone" flows).

/** Read dark modules from the QR SVG, scale pixels with a quiet zone, and decode with jsQR. */
export async function scanQrCode(qr: Locator): Promise<string> {
  const { size, cells } = await qr.evaluate((svg) => {
    const box = svg.getAttribute("viewBox")?.split(" ").map(Number) ?? [];
    return {
      size: box[2] ?? 0,
      cells: [...svg.querySelectorAll("rect")].map((rect) => [
        Number(rect.getAttribute("x")),
        Number(rect.getAttribute("y")),
      ]),
    };
  });
  const scale = 4;
  const quiet = 4;
  const width = (size + quiet * 2) * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [x = 0, y = 0] of cells)
    for (let dy = 0; dy < scale; dy++)
      for (let dx = 0; dx < scale; dx++) {
        const offset = (((y + quiet) * scale + dy) * width + (x + quiet) * scale + dx) * 4;
        pixels[offset] = 0;
        pixels[offset + 1] = 0;
        pixels[offset + 2] = 0;
      }
  // jsqr is CommonJS: Node's default import yields module.exports, with the function on .default.
  const decoded = jsqr.default(pixels, width, width);
  if (!decoded) throw new Error("QR code not readable.");
  return decoded.data;
}
