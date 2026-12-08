import { loadVtModule } from "../src/node.ts";
import { ScreenWriter } from "../src/screen.ts";
import { createVtRuntime, RECENT_SCROLLBACK_LINES } from "../src/vt.ts";
// Local terminal engine throughput benchmark (ADR-0028): same flood stream as original perf.test.ts -- 240x70, two passes, 322 batches, ~1 MB.
// - Parse throughput: counts only time spent writing into wasm.
// - Capture per batch: capture (row-packed dirty rows inside wasm) + copy into screen SAB, i.e., work the parser worker does before renderer sees a new frame.
// Wall-clock readings vary with machine load, so this is excluded from `pnpm check`; deterministic gate assertions are in src/capture-cost.test.ts (call counts and
// dirty row counts). Scales thresholds against a local calibration unit and exits non-zero when exceeded, for manual runs on dedicated bench hosts or engine changes:
//   pnpm --filter @sigo/terminal-vt bench
// Prototype measurements are in docs/research/terminal-presentation-p0.md (~90 MB/s parse in Node, row-wise raw cell read p50 0.043 ms/batch).
import { floodStream } from "../test/streams.ts";

const COLS = 240;
const ROWS = 70;
const PASSES = 2;
/**
 * Thresholds scaled by calibration unit (on a 1 ms calibration host: >= 40 MB/s parse, <= 0.4 ms per-batch capture p95). On a ~2.6 ms host
 * measured ~87 MB/s parse and ~0.19 ms capture p95 (~5x headroom); legacy cell-by-cell C API packing (~4 ms p95) fails.
 */
const MIN_PARSE_MBPS_PER_UNIT = 40;
const MAX_READ_P95_MS_PER_UNIT = 0.4;

/** Local calibration benchmark: fixed integer/memory workload, taking the fastest of multiple rounds. */
function calibrate(batches = 15): number {
  const buffer = new Uint8Array(256 * 1024);
  for (let index = 0; index < buffer.length; index += 1) buffer[index] = (index * 31) & 0xff;
  let fastest = Number.POSITIVE_INFINITY;
  let sink = 0;
  for (let batch = 0; batch < batches + 5; batch += 1) {
    const begin = performance.now();
    for (let round = 0; round < 8; round += 1) {
      let hash = 0x811c9dc5;
      for (let index = 0; index < buffer.length; index += 1) {
        hash = Math.imul(hash ^ (buffer[index] ?? 0), 0x01000193);
        buffer[index] = (hash >>> 24) & 0xff;
      }
      sink ^= hash;
    }
    if (batch >= 5) fastest = Math.min(fastest, performance.now() - begin);
  }
  if (sink === 0.5) throw new Error("标尺结果被优化掉了");
  return fastest;
}

function percentile(samples: readonly number[], q: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? Number.NaN;
}

const encoder = new TextEncoder();
const stream = floodStream(COLS, ROWS).map((chunk) => encoder.encode(chunk));
const streamBytes = stream.reduce((sum, chunk) => sum + chunk.byteLength, 0) * PASSES;

async function measure() {
  const runtime = await createVtRuntime(await loadVtModule());
  const run = () => {
    const vt = runtime.createTerminal(COLS, ROWS, RECENT_SCROLLBACK_LINES);
    const screen = new ScreenWriter(COLS, ROWS);
    const parse: number[] = [];
    const read: number[] = [];
    for (let pass = 0; pass < PASSES; pass += 1)
      for (const chunk of stream) {
        const begin = performance.now();
        vt.write(chunk);
        const parsed = performance.now();
        screen.publish(vt.capture(), vt.title);
        read.push(performance.now() - parsed);
        parse.push(parsed - begin);
      }
    vt.free();
    return { parse, read };
  };
  run(); // Warmup (JIT, wasm allocator), excluded from measurement.
  const { parse, read } = run();
  const parseMs = parse.reduce((sum, value) => sum + value, 0);
  return {
    batches: read.length,
    streamMiB: Math.round((streamBytes / 2 ** 20) * 100) / 100,
    parseMBps: Math.round(streamBytes / 1e6 / (parseMs / 1000)),
    readP50: Math.round(percentile(read, 0.5) * 1000) / 1000,
    readP95: Math.round(percentile(read, 0.95) * 1000) / 1000,
  };
}

function violations(unit: number, report: Awaited<ReturnType<typeof measure>>): string[] {
  const failures: string[] = [];
  const minParse = MIN_PARSE_MBPS_PER_UNIT / unit;
  const maxRead = MAX_READ_P95_MS_PER_UNIT * unit;
  if (report.parseMBps < minParse)
    failures.push(`解析 ${report.parseMBps} MB/s，低于门槛 ${minParse.toFixed(1)} MB/s`);
  if (report.readP95 > maxRead)
    failures.push(`每批读屏 p95 ${report.readP95} ms，超过门槛 ${maxRead.toFixed(3)} ms`);
  return failures;
}

const unit = calibrate();
const report = await measure();
console.log(JSON.stringify({ unitMs: Math.round(unit * 1000) / 1000, ...report }, null, 2));
const failures = violations(unit, report);
for (const failure of failures) console.error(`未达标：${failure}`);
process.exitCode = failures.length === 0 ? 0 : 1;
