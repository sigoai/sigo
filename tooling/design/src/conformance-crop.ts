import sharp from "sharp";

import { PIXEL_TOLERANCE } from "./conformance-diff.ts";

/**
 * Content cropping for conformance: a board render is the whole board viewport with the component placed on a padded
 * background, while an implementation screenshot can carry a Gallery frame or page background around the component. Both
 * are cropped to their content box, so the comparison aligns the component itself instead of its surroundings.
 */

export type Rect = { left: number; top: number; width: number; height: number };

type Raw = { data: Buffer; width: number; height: number };
type Box = { left: number; top: number; right: number; bottom: number };
type Point = [number, number];

/**
 * Pixels this close to a frame corner, in both directions, may differ from the frame (rounded corners, antialiasing): a
 * tenth of the frame's shorter side, at most 48 pixels (24 CSS pixels at 2x).
 */
const MAX_CORNER = 48;
const cornerOf = (frame: Box) =>
  Math.min(
    MAX_CORNER,
    Math.floor(Math.min(frame.right - frame.left, frame.bottom - frame.top) / 10),
  );

const offset = (raw: Raw, [x, y]: Point) => (y * raw.width + x) * 4;

function close(raw: Raw, a: number, b: number, tolerance: number): boolean {
  for (let channel = 0; channel < 4; channel++) {
    if (Math.abs(raw.data[a + channel]! - raw.data[b + channel]!) > tolerance) return false;
  }
  return true;
}

const near = (value: number, from: number, to: number, corner: number) =>
  value - from < corner || to - value < corner;

/** Whether the point lies in a corner of any frame found so far. */
const inCorner = (frames: Box[], [x, y]: Point) =>
  frames.some((frame) => {
    const corner = cornerOf(frame);
    return near(x, frame.left, frame.right, corner) && near(y, frame.top, frame.bottom, corner);
  });

function row(y: number, box: Box): Point[] {
  return Array.from({ length: box.right - box.left + 1 }, (_, index) => [box.left + index, y]);
}

function column(x: number, box: Box): Point[] {
  return Array.from({ length: box.bottom - box.top + 1 }, (_, index) => [x, box.top + index]);
}

/**
 * The content box of an image, peeled one ring of background at a time: edge rows and columns matching the current
 * background colour are removed from all four sides; when no edge matches but all four edges are uniform in one new colour
 * (a frame line, or the fill inside a frame), that colour becomes the background and peeling goes on, ignoring the frame's
 * rounded corners. It stops when an edge crosses content. Undefined for an image with no content at all.
 */
export function contentBox(raw: Raw, tolerance = PIXEL_TOLERANCE): Rect | undefined {
  const box: Box = { left: 0, top: 0, right: raw.width - 1, bottom: raw.height - 1 };
  const frames: Box[] = [];
  let background = offset(raw, [0, 0]);
  const matches = (line: Point[], reference: number, corners: Box[]) =>
    line.every(
      (point) => inCorner(corners, point) || close(raw, offset(raw, point), reference, tolerance),
    );
  const edges = () => [
    row(box.top, box),
    row(box.bottom, box),
    column(box.left, box),
    column(box.right, box),
  ];
  for (;;) {
    let peeled = false;
    const [top, bottom, left, right] = edges();
    if (box.bottom > box.top && matches(top!, background, frames)) {
      box.top += 1;
      peeled = true;
    }
    if (box.bottom > box.top && matches(bottom!, background, frames)) {
      box.bottom -= 1;
      peeled = true;
    }
    if (box.right > box.left && matches(left!, background, frames)) {
      box.left += 1;
      peeled = true;
    }
    if (box.right > box.left && matches(right!, background, frames)) {
      box.right -= 1;
      peeled = true;
    }
    if (peeled) continue;
    // A new ring needs an interior, so a small block of content is never mistaken for one.
    if (box.right - box.left < 2 || box.bottom - box.top < 2) break;
    const candidate = { ...box };
    const corners = [...frames, candidate];
    const first = edges()[0]!.find((point) => !inCorner(corners, point));
    if (first === undefined) break;
    const reference = offset(raw, first);
    if (close(raw, reference, background, tolerance)) break;
    if (!edges().every((line) => matches(line, reference, corners))) break;
    frames.push(candidate);
    background = reference;
  }
  const first = offset(raw, [box.left, box.top]);
  let content = false;
  for (let y = box.top; y <= box.bottom && !content; y++) {
    for (let x = box.left; x <= box.right; x++) {
      if (!close(raw, offset(raw, [x, y]), first, tolerance)) {
        content = true;
        break;
      }
    }
  }
  if (!content) return undefined;
  return {
    left: box.left,
    top: box.top,
    width: box.right - box.left + 1,
    height: box.bottom - box.top + 1,
  };
}

/** `png` cropped to its content box, unchanged when it has no content. */
export async function cropToContent(png: Buffer): Promise<{ png: Buffer; box: Rect | null }> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const box = contentBox({ data, width: info.width, height: info.height });
  if (box === undefined) return { png, box: null };
  return { png: await sharp(png).extract(box).png().toBuffer(), box };
}
