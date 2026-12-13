import { crc32 } from "node:zlib";

import type { TerminalImageType } from "@sigo/terminals/contract";

// Images pasted over the data channel undergo format validation before being written to disk (ADR-0027, SIGO-288).
// The former terminal host used the Rust `image` crate for full decoding; after host removal (ADR-0028), Host daemon
// checks structure only: signature, intact chunks, non-zero dimensions within pixel limits, image data presence,
// and intact trailer. Pixels are not decoded since the deliverable is a file read by programs on the target machine.

/** Same limit as the former host: max 8192 x 8192 per image and 16M total pixels. */
const MAX_SIDE = 8192;
const MAX_PIXELS = 16 * 1024 * 1024;

function sizeOk(width: number, height: number): boolean {
  return (
    width > 0 &&
    height > 0 &&
    width <= MAX_SIDE &&
    height <= MAX_SIDE &&
    width * height <= MAX_PIXELS
  );
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

/** PNG: signature, chunk lengths and CRCs; IHDR first with dimensions, at least one IDAT, ending cleanly with empty IEND. */
function validPng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || ascii(bytes, 1, 3) !== "PNG" || view.getUint32(4) !== 0x0d0a1a0a)
    return false;
  if (bytes[0] !== 0x89) return false;
  let offset = 8;
  let index = 0;
  let data = false;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) return false;
    const type = ascii(bytes, offset + 4, 4);
    if (crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== view.getUint32(end - 4))
      return false;
    if (index === 0) {
      if (type !== "IHDR" || length !== 13) return false;
      if (!sizeOk(view.getUint32(offset + 8), view.getUint32(offset + 12))) return false;
    }
    if (type === "IDAT" && length > 0) data = true;
    if (type === "IEND") return length === 0 && end === bytes.length && data;
    offset = end;
    index += 1;
  }
  return false;
}

/** GIF: GIF87a / GIF89a header, logical screen dimensions, at least one image descriptor (0x2C), ending with 0x3B. */
function validGif(bytes: Uint8Array): boolean {
  const header = ascii(bytes, 0, 6);
  if (bytes.length < 14 || (header !== "GIF87a" && header !== "GIF89a")) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!sizeOk(view.getUint16(6, true), view.getUint16(8, true))) return false;
  if (bytes[bytes.length - 1] !== 0x3b) return false;
  return bytes.includes(0x2c, 13);
}

/** JPEG: starts with SOI, ends with EOI, SOF segment specifies dimensions, followed by a scan segment (SOS). */
function validJpeg(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  let frame = false;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return false;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const length = view.getUint16(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) return false;
    // SOF0-SOF15, excluding DHT (C4), JPG (C8), and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) return false;
      if (!sizeOk(view.getUint16(offset + 7), view.getUint16(offset + 5))) return false;
      frame = true;
    }
    if (marker === 0xda) return frame;
    offset += 2 + length;
  }
  return false;
}

/** WebP: RIFF length matches file length, first chunk VP8 / VP8L / VP8X specifies dimensions. */
function validWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP")
    return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== bytes.length - 8) return false;
  const chunk = ascii(bytes, 12, 4);
  const length = view.getUint32(16, true);
  if (20 + length > bytes.length) return false;
  if (chunk === "VP8 ") {
    if (length < 10 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return false;
    return sizeOk(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  }
  if (chunk === "VP8L") {
    if (length < 5 || bytes[20] !== 0x2f) return false;
    const bits = view.getUint32(21, true);
    return sizeOk((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (chunk === "VP8X") {
    if (length < 10) return false;
    const width = (bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16);
    const height = (bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16);
    return sizeOk(width + 1, height + 1);
  }
  return false;
}

/** Deliver only when the declared MIME type matches the structural format. */
export function validTerminalImage(bytes: Uint8Array, type: TerminalImageType): boolean {
  switch (type) {
    case "image/png":
      return validPng(bytes);
    case "image/gif":
      return validGif(bytes);
    case "image/jpeg":
      return validJpeg(bytes);
    case "image/webp":
      return validWebp(bytes);
  }
}
