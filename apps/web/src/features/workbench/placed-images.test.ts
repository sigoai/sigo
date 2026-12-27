// @vitest-environment node
import { INFO, INFO_WORDS, PLACEMENT, PLACEMENT_WORDS } from "@sigo/terminal-engine/layout";
import { expect, test } from "vitest";

import { PlacedImages } from "./placed-images.ts";

function source(...images: { id: number; generation: number }[]) {
  const placements = new Uint32Array(images.length * PLACEMENT_WORDS);
  for (const [at, { id, generation }] of images.entries()) {
    placements[at * PLACEMENT_WORDS + PLACEMENT.image] = id;
    placements[at * PLACEMENT_WORDS + PLACEMENT.generation] = generation;
  }
  return {
    placements: () => placements,
    image: (id: number) => ({
      id,
      generation: images.find((image) => image.id === id)?.generation ?? 0,
      width: 1,
      height: 1,
      imageWidth: 1,
      imageHeight: 1,
      rgba: new Uint8Array(4),
    }),
  };
}

const info = new Uint32Array(INFO_WORDS);
info[INFO.scrollback] = 30;
const none = new Uint32Array(0);
const window = (top: number) => ({
  top,
  update: { info, rows: new Uint16Array(0), cells: none, extras: none },
});

test("pixels are sent once, and again after the image changed or left the screen", () => {
  const images = new PlacedImages();
  const sent = (...shown: { id: number; generation: number }[]) =>
    images.take(source(...shown), window(30)).pixels.map(({ id }) => id);
  const one = { id: 1, generation: 1 };
  const two = { id: 2, generation: 1 };
  expect(sent(one, one, two)).toEqual([1, 2]);
  expect(sent(one, two)).toEqual([]);
  expect(sent({ id: 1, generation: 2 }, two)).toEqual([1]);
  expect(sent(two)).toEqual([]);
  expect(sent({ id: 1, generation: 2 }, two)).toEqual([1]);
  images.reset();
  expect(sent(two)).toEqual([2]);
});

test("images move with the lines of the window", () => {
  const images = new PlacedImages();
  expect(images.take(source(), window(30)).offset).toBe(0);
  expect(images.take(source(), window(18)).offset).toBe(12);
  // The window can start below the first row of a program that uses only some of its rows.
  expect(images.take(source(), window(33)).offset).toBe(-3);
});
