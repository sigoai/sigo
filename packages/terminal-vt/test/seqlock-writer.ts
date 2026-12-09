// Contended seqlock writer for `screen-rows.test.ts`: publishes frames as fast as it can, filling every cell and extra word of every
// row with the frame number and titling each frame `f<frame>`, so a reader can tell whether a read mixed two frames. Node-only.
import { parentPort, workerData } from "node:worker_threads";

import { z } from "zod";

import { CELL_WORDS, EXTRA_WORDS, INFO, INFO_WORDS } from "../src/layout.ts";
import { ScreenWriter } from "../src/screen.ts";

const port = parentPort;
if (!port) throw new Error("seqlock-writer can only run inside worker_threads.");
const { cols, rows, durationMs } = z
  .object({ cols: z.number().int(), rows: z.number().int(), durationMs: z.number() })
  .parse(workerData);

const writer = new ScreenWriter(cols, rows);
const info = new Uint32Array(INFO_WORDS);
info[INFO.cols] = cols;
info[INFO.rows] = rows;
const cells = new Uint32Array(cols * rows * CELL_WORDS);
const extras = new Uint32Array(rows * EXTRA_WORDS);
const dirty = new Uint8Array(rows).fill(1);

port.postMessage(writer.buffer);
port.once("message", () => {
  const until = performance.now() + durationMs;
  let published = 0;
  while (performance.now() < until) {
    const next = writer.frame + 1;
    cells.fill(next);
    extras.fill(next);
    writer.publish({ cols, rows, info, cells, extras, dirty }, `f${next}`);
    published += 1;
  }
  port.postMessage(published);
});
