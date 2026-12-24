import { expect, test } from "nsh/test";

import { parsePreviewSize, placePreview } from "./live-preview-placement.ts";

const area = { origin: { x: 0, y: 25 }, size: { width: 1440, height: 850 } };

test("a window opens over the middle of the main window and later ones step aside", () => {
  const main = { origin: { x: 100, y: 50 }, size: { width: 1280, height: 800 } };
  const size = { width: 1120, height: 760 };
  expect(placePreview(size, area, main, 0)).toEqual({ size, position: { x: 180, y: 70 } });
  expect(placePreview(size, area, main, 1)).toEqual({ size, position: { x: 204, y: 94 } });
});

test("a window stays inside the work area", () => {
  const corner = { origin: { x: 1300, y: 700 }, size: { width: 640, height: 420 } };
  const placed = placePreview({ width: 1120, height: 760 }, area, corner, 3);
  expect(placed.position).toEqual({ x: 320, y: 115 });
  const small = { origin: { x: 0, y: 25 }, size: { width: 1024, height: 600 } };
  expect(placePreview({ width: 1120, height: 760 }, small, small, 2)).toEqual({
    size: { width: 1024, height: 600 },
    position: { x: 0, y: 25 },
  });
});

test("only a usable size is kept", () => {
  expect(parsePreviewSize('{"width":900,"height":700}')).toEqual({ width: 900, height: 700 });
  for (const raw of [null, "", "{", "7", '{"width":100,"height":700}', '{"width":"900"}']) {
    expect(parsePreviewSize(raw)).toEqual({ width: 1120, height: 760 });
  }
});
