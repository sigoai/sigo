import { Worker } from "node:worker_threads";

import { describe, expect, it } from "vitest";

import { CELL_WORDS, EXTRA_WORDS, INFO, INFO_WORDS } from "./layout.ts";
import * as screenEntry from "./screen.ts";
import { HEADER, ScreenRows, ScreenWriter, createRowStaging, type PackedFrame } from "./screen.ts";

// Seqlock row reads without full-screen mirrors (ADR-0047 decision 4). Frames are literal fixtures; the contention test uses a
// real second thread so torn reads would surface as mixed frame numbers.

function frame(
  cols: number,
  rows: number,
  text: readonly string[],
  dirtyRows?: readonly number[],
): PackedFrame {
  const info = new Uint32Array(INFO_WORDS);
  info[INFO.cols] = cols;
  info[INFO.rows] = rows;
  const cells = new Uint32Array(cols * rows * CELL_WORDS);
  // ASCII fixtures: one UTF-16 unit per cell.
  text.forEach((line, y) => {
    for (let x = 0; x < line.length; x += 1)
      cells[(y * cols + x) * CELL_WORDS] = line.charCodeAt(x);
  });
  const dirty = new Uint8Array(rows);
  for (const y of dirtyRows ?? text.map((_, index) => index)) dirty[y] = 1;
  return { cols, rows, info, cells, extras: new Uint32Array(rows * EXTRA_WORDS), dirty };
}

describe("seqlock row reads", () => {
  it("exposes only the row reader, not the old full-grid mirror reader", () => {
    expect(Object.keys(screenEntry)).not.toContain("ScreenReader");
  });

  it("reads every row on first read, then only rows rewritten since the caller's stamp", () => {
    const writer = new ScreenWriter(10, 4);
    writer.publish(frame(10, 4, ["one", "two", "three", "four"]), "title");
    const rows = new ScreenRows(writer.buffer);

    const first = rows.readDirty();
    if (!first) throw new Error("Torn read on an idle screen.");
    expect(first.rowIndexes).toEqual([0, 1, 2, 3]);
    expect(first.rowIndexes.map((_, index) => first.text(index))).toEqual([
      "one",
      "two",
      "three",
      "four",
    ]);
    expect(first.title).toBe("title");

    writer.publish(frame(10, 4, ["one", "TWO", "three", "FOUR"], [1, 3]), "title");
    const second = rows.readDirty(first.stamp);
    if (!second) throw new Error("Torn read on an idle screen.");
    expect(second.rowIndexes).toEqual([1, 3]);
    expect([second.text(0), second.text(1)]).toEqual(["TWO", "FOUR"]);
    expect(rows.readDirty(second.stamp)?.rowIndexes).toEqual([]);
  });

  it("re-reads all rows when the grid size changed since the stamp", () => {
    const writer = new ScreenWriter(10, 4);
    writer.publish(frame(10, 3, ["a", "b", "c"]), "");
    const rows = new ScreenRows(writer.buffer);
    const first = rows.readDirty();
    writer.publish(frame(8, 4, ["a", "b", "c", "d"], [3]), "");
    expect(rows.readDirty(first?.stamp)?.rowIndexes).toEqual([0, 1, 2, 3]);
  });

  it("reads requested rows on demand and stages only those rows", () => {
    const writer = new ScreenWriter(200, 120);
    writer.publish(frame(200, 120, ["top", "middle"]), "");
    const staging = createRowStaging();
    const read = new ScreenRows(writer.buffer, staging).readRows([1, 999, 0]);
    expect(read?.rowIndexes).toEqual([1, 0]);
    expect([read?.text(0), read?.text(1)]).toEqual(["middle", "top"]);
    // Staging holds two rows, not a 200x120 mirror.
    expect(staging.cellWords).toBeLessThan(200 * 4 * CELL_WORDS);
  });

  it("peeks dirty rows and header without copying any cells", () => {
    const writer = new ScreenWriter(80, 24);
    writer.publish(frame(80, 24, ["a", "b", "c"]), "peek");
    const staging = createRowStaging();
    const rows = new ScreenRows(writer.buffer, staging);
    const first = rows.peekDirty();
    expect(first?.rowIndexes).toHaveLength(24);
    expect(first?.title).toBe("peek");
    writer.publish(frame(80, 24, ["a", "B"], [1]), "peek");
    expect(rows.peekDirty(first?.stamp)?.rowIndexes).toEqual([1]);
    expect(staging.cellWords).toBe(0);
  });

  it("gives up after the retry budget while the writer holds the lock", () => {
    const writer = new ScreenWriter(10, 2);
    writer.publish(frame(10, 2, ["x", "y"]), "");
    Atomics.add(new Int32Array(writer.buffer), HEADER.seq, 1);
    expect(new ScreenRows(writer.buffer).readAll(3)).toBeUndefined();
  });

  it("aborts before copying cells when the writer publishes while dirty rows are picked", () => {
    const writer = new ScreenWriter(80, 24);
    writer.publish(frame(80, 24, ["a", "b"]), "");
    const words = new Int32Array(writer.buffer);
    let published = false;
    // The row pick reads the caller's stamp; the writer completes a publish (even sequence) at that moment.
    const since = {
      cols: 80,
      rows: 24,
      get frame() {
        if (!published) {
          published = true;
          Atomics.add(words, HEADER.seq, 2);
        }
        return 0;
      },
    };
    const staging = createRowStaging();
    expect(new ScreenRows(writer.buffer, staging).readDirty(since, 1)).toBeUndefined();
    expect(staging.cellWords).toBe(0);
  });

  it("never returns rows from two different frames under a concurrent writer", async () => {
    const cols = 120;
    const height = 40;
    const worker = new Worker(new URL("../test/seqlock-writer.ts", import.meta.url), {
      workerData: { cols, rows: height, durationMs: 400 },
    });
    const buffer = await new Promise<unknown>((resolve) => worker.once("message", resolve));
    if (!(buffer instanceof SharedArrayBuffer)) throw new Error("Writer did not share its buffer.");
    const rows = new ScreenRows(buffer);
    const done = new Promise<unknown>((resolve) => worker.once("message", resolve));
    worker.postMessage("go", []);

    let consistent = 0;
    let abandoned = 0;
    const mixed: string[] = [];
    const until = performance.now() + 350;
    while (performance.now() < until) {
      const read = rows.readAll(2);
      if (!read) {
        abandoned += 1;
        continue;
      }
      if (read.frame === 0) continue;
      const expected = `f${read.frame}`;
      let ok = read.title === expected;
      for (let index = 0; ok && index < read.rowIndexes.length; index += 1)
        ok =
          read.cells(index).every((word) => word === read.frame) &&
          read.extraWords(index).every((word) => word === read.frame);
      if (ok) consistent += 1;
      else if (mixed.length < 3) mixed.push(`frame ${read.frame} title ${read.title}`);
    }
    const published = await done;
    await worker.terminate();

    expect(mixed).toEqual([]);
    expect(consistent).toBeGreaterThan(0);
    expect(published).toEqual(expect.any(Number));
    expect(consistent + abandoned).toBeGreaterThan(10);
  });
});
