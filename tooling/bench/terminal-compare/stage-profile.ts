// Parse worker stage timing benchmark (SIGO-318):
// Runs on the real @sigo/terminal-vt wasm runtime using the exact same two deterministic payloads as the same-machine comparison
// (seq 1 2000000 and ~50 MiB SGR+CJK text) plus 4+1 multi-terminal round-robin slice scheduling, accurately measuring:
// 1. Single-terminal pure parse (vt.write) duration and throughput (MiB/s);
// 2. Screen capture + SAB copy (vt.capture + ScreenWriter.publish) duration per 64 KiB slice (p50 / p95 / p99);
// 3. Queueing delay in the same worker for a single-byte echo on the 5th terminal while 4 terminals consume 64 KiB flood slices concurrently.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { loadVtModule } from "../../../packages/terminal-vt/src/node.ts";
import { ScreenWriter } from "../../../packages/terminal-vt/src/screen.ts";
import {
  createVtRuntime,
  RECENT_SCROLLBACK_LINES,
  WRITE_SLICE_BYTES,
} from "../../../packages/terminal-vt/src/vt.ts";
import { summarizeLatencies } from "../key-to-pixel/stats.ts";
import { DEFAULT_CJK_SGR_BYTES, writeSgrCjkPayload } from "./payload.ts";

const COLS = 120;
const ROWS = 40;
const OUT_DIR = resolve(".scratch/terminal-compare");

function buildSeqBuffer(): Uint8Array {
  const parts: string[] = [];
  for (let i = 1; i <= 2_000_000; i += 1) parts.push(`${i}\n`);
  return new TextEncoder().encode(parts.join(""));
}

interface PayloadProfile {
  readonly name: string;
  readonly bytes: number;
  readonly slices: number;
  readonly totalMs: number;
  readonly parseTotalMs: number;
  readonly publishTotalMs: number;
  readonly effectiveMiBPerSec: number;
  readonly parseOnlyMiBPerSec: number;
  readonly sliceParseMs: ReturnType<typeof summarizeLatencies>;
  readonly slicePublishMs: ReturnType<typeof summarizeLatencies>;
  readonly memoryBytes: number;
}

async function profilePayload(name: string, data: Uint8Array): Promise<PayloadProfile> {
  const runtime = await createVtRuntime(await loadVtModule());
  const vt = runtime.createTerminal(COLS, ROWS, RECENT_SCROLLBACK_LINES);
  const screen = new ScreenWriter(COLS, ROWS);

  // Warm up a small slice to avoid cold JIT skew.
  vt.write(data.subarray(0, Math.min(WRITE_SLICE_BYTES, data.byteLength)));
  screen.publish(vt.capture(true), vt.title);

  const sliceParse: number[] = [];
  const slicePublish: number[] = [];
  const totalBegin = performance.now();

  for (let offset = 0; offset < data.byteLength; offset += WRITE_SLICE_BYTES) {
    const chunk = data.subarray(offset, Math.min(offset + WRITE_SLICE_BYTES, data.byteLength));
    const t0 = performance.now();
    vt.write(chunk);
    const t1 = performance.now();
    screen.publish(vt.capture(), vt.title);
    const t2 = performance.now();
    sliceParse.push(t1 - t0);
    slicePublish.push(t2 - t1);
  }

  const totalMs = performance.now() - totalBegin;
  const parseTotalMs = sliceParse.reduce((a, b) => a + b, 0);
  const publishTotalMs = slicePublish.reduce((a, b) => a + b, 0);
  const mib = data.byteLength / (1024 * 1024);
  const memoryBytes = runtime.memoryBytes;
  vt.free();

  return {
    name,
    bytes: data.byteLength,
    slices: sliceParse.length,
    totalMs,
    parseTotalMs,
    publishTotalMs,
    effectiveMiBPerSec: mib / (totalMs / 1000),
    parseOnlyMiBPerSec: mib / (parseTotalMs / 1000),
    sliceParseMs: summarizeLatencies(sliceParse),
    slicePublishMs: summarizeLatencies(slicePublish),
    memoryBytes,
  };
}

/** Simulate channel/parse worker 64 KiB round-robin scheduling: 4 flooding terminals + 1 interactive terminal echo. */
async function profileMultiPaneContention(flood: Uint8Array, rounds = 120) {
  const runtime = await createVtRuntime(await loadVtModule());
  const flooders = Array.from({ length: 4 }, () => ({
    vt: runtime.createTerminal(60, 20, RECENT_SCROLLBACK_LINES),
    screen: new ScreenWriter(60, 20),
    offset: 0,
  }));
  const echo = {
    vt: runtime.createTerminal(60, 20, RECENT_SCROLLBACK_LINES),
    screen: new ScreenWriter(60, 20),
  };
  const keyByte = new TextEncoder().encode("x");
  const eraseByte = new TextEncoder().encode("\b \b");

  // Warm up.
  for (const f of flooders) {
    f.vt.write(flood.subarray(0, WRITE_SLICE_BYTES));
    f.screen.publish(f.vt.capture(true), f.vt.title);
  }
  echo.vt.write(keyByte);
  echo.screen.publish(echo.vt.capture(true), echo.vt.title);

  // Within the same parse worker, one pump round processes 64 KiB for each of the 4 flooding terminals + 1 byte for the 5th terminal.
  const sameWorkerQueueWaitMs: number[] = [];
  const echoOwnMs: number[] = [];
  for (let i = 0; i < rounds; i += 1) {
    const t0 = performance.now();
    for (const f of flooders) {
      const end = Math.min(f.offset + WRITE_SLICE_BYTES, flood.byteLength);
      f.vt.write(flood.subarray(f.offset, end));
      f.screen.publish(f.vt.capture(), f.vt.title);
      f.offset = end >= flood.byteLength ? 0 : end;
    }
    const tBeforeEcho = performance.now();
    echo.vt.write(i % 2 === 0 ? keyByte : eraseByte);
    echo.screen.publish(echo.vt.capture(), echo.vt.title);
    const tAfterEcho = performance.now();
    sameWorkerQueueWaitMs.push(tAfterEcho - t0);
    echoOwnMs.push(tAfterEcho - tBeforeEcho);
  }

  for (const f of flooders) f.vt.free();
  echo.vt.free();

  return {
    rounds,
    sliceBytes: WRITE_SLICE_BYTES,
    sameWorkerPumpTotalMs: summarizeLatencies(sameWorkerQueueWaitMs),
    echoOwnProcessMs: summarizeLatencies(echoOwnMs),
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      "cjk-file": { type: "string" },
      output: { type: "string", default: join(OUT_DIR, "stage-vt-profile.json") },
    },
  });

  const cjkPath = values["cjk-file"] ?? join(OUT_DIR, "payloads", "sgr-cjk-50mb.txt");
  await mkdir(join(OUT_DIR, "payloads"), { recursive: true });
  let cjkData: Uint8Array;
  try {
    cjkData = new Uint8Array(await readFile(cjkPath));
  } catch (error: unknown) {
    // Generate the payload file on demand if it does not exist yet; rethrow other I/O errors.
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    await writeSgrCjkPayload(cjkPath, DEFAULT_CJK_SGR_BYTES);
    cjkData = new Uint8Array(await readFile(cjkPath));
  }

  const seqData = buildSeqBuffer();
  const seq = await profilePayload("seq-2m", seqData);
  const cjk = await profilePayload("sgr-cjk-50mb", cjkData);
  const contention = await profileMultiPaneContention(cjkData);

  const report = {
    measuredAt: new Date().toISOString(),
    grid: { cols: COLS, rows: ROWS },
    sliceBytes: WRITE_SLICE_BYTES,
    seq,
    cjk,
    contention,
  };

  await mkdir(resolve(values.output, ".."), { recursive: true });
  await writeFile(values.output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report, null, 2));
}

await main();
