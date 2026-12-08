import { describe, expect, it } from "vitest";

import { floodStream } from "../test/streams.ts";
import { loadVtModule, vtWasmPath } from "./node.ts";
import { ScreenWriter } from "./screen.ts";
import { RECENT_SCROLLBACK_LINES, VtRuntime, WRITE_SLICE_BYTES } from "./vt.ts";

// Screen-read cost (ADR-0028): assert on operation counts rather than wall-clock time so results stay stable under load.
// - Each batch crosses the wasm boundary only once for packing (capture + info + 3 buffer pointers), independent of grid size;
//   the old per-cell C API packing (one call per cell) scaled with cell count.
// - Writes are sliced into <=64 KB chunks, one `sigo_vt_write` call per slice.
// - Screen reads only re-pack modified rows: changing one row yields 1 dirty row.
// Wall-clock throughput and per-batch timing are measured for reporting in `pnpm --filter @sigo/terminal-vt bench` (scripts/bench.ts).
const available = vtWasmPath() !== undefined || process.env.CI !== undefined;

/** Wrap exports with call counters to record how many times each wasm export is invoked. */
function counting(instance: WebAssembly.Instance) {
  const calls = new Map<string, number>();
  const exports: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(instance.exports)) {
    exports[name] =
      typeof value === "function"
        ? (...args: unknown[]) => {
            calls.set(name, (calls.get(name) ?? 0) + 1);
            return (value as (...inner: unknown[]) => unknown)(...args);
          }
        : value;
  }
  const wrapped = { exports } as unknown as WebAssembly.Instance;
  return { wrapped, calls };
}

async function countedRuntime() {
  const instance = await WebAssembly.instantiate(await loadVtModule(), {});
  const { wrapped, calls } = counting(instance);
  return { runtime: new VtRuntime(wrapped), calls };
}

function total(calls: Map<string, number>) {
  return [...calls.values()].reduce((sum, count) => sum + count, 0);
}

const encoder = new TextEncoder();

describe.runIf(available)("本地终端引擎读屏成本", () => {
  it("刷屏流每批读屏的 wasm 调用次数固定，与网格大小无关", async () => {
    const perBatch = new Map<string, number[]>();
    for (const [cols, rows] of [
      [80, 24],
      [240, 70],
    ] as const) {
      const { runtime, calls } = await countedRuntime();
      const vt = runtime.createTerminal(cols, rows, RECENT_SCROLLBACK_LINES);
      const screen = new ScreenWriter(cols, rows);
      const counts: number[] = [];
      for (const chunk of floodStream(cols, rows).map((text) => encoder.encode(text))) {
        vt.write(chunk);
        calls.clear();
        screen.publish(vt.capture(), vt.title);
        counts.push(total(calls));
      }
      vt.free();
      perBatch.set(`${cols}x${rows}`, counts);
    }
    for (const counts of perBatch.values()) expect(new Set(counts)).toEqual(new Set([5]));
  });

  it("写入按 64 KB 切片，每片一次 wasm 写入", async () => {
    const { runtime, calls } = await countedRuntime();
    const vt = runtime.createTerminal(80, 24);
    calls.clear();
    vt.write(new Uint8Array(WRITE_SLICE_BYTES * 2 + 1).fill(0x61));
    expect(calls.get("sigo_vt_write")).toBe(3);
    vt.free();
  });

  it("只改一行时读屏只重打包这一行", async () => {
    const { runtime } = await countedRuntime();
    const vt = runtime.createTerminal(240, 70);
    // Position cursor on row 10 and write on that row: no other rows should be re-packed.
    vt.write(encoder.encode("\x1b[2J\x1b[10;1H"));
    vt.capture(true);
    vt.write(encoder.encode("hello"));
    const frame = vt.capture();
    expect(frame.dirtyRows).toBe(1);
    expect(
      [...frame.dirty].map((flag, row) => (flag === 1 ? row : -1)).filter((row) => row >= 0),
    ).toEqual([9]);
    vt.free();
  });
});
