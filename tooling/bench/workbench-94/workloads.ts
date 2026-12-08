// Standard external workload definitions, PTY workload scripts, and effective rate math for SIGO-458.
import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";

export const WORKBENCH_94_WORKLOADS = [
  "idle",
  "neighbor-10hz",
  "agent-title-churn",
  "neighbor-cjk-flood",
] as const;

export type Workbench94WorkloadId = (typeof WORKBENCH_94_WORKLOADS)[number];

export const FOREGROUND_CJK_PROBE_TOKEN = "SIGO458_CJK_中文_日本語_한국어_OK";

export interface EffectiveWorkloadRates {
  readonly durationSec: number;
  readonly neighborFramesDelta: number;
  readonly neighborBytesDelta: number;
  readonly neighborFramesPerSec: number;
  readonly neighborBytesPerSec: number;
  readonly neighborMiBPerSec: number;
  readonly agentTitleEventsDelta: number;
  readonly agentTitleEventsPerSec: number;
}

export function computeEffectiveWorkloadRates(params: {
  readonly elapsedMs: number;
  readonly neighborFramesDelta: number;
  readonly neighborBytesDelta: number;
  readonly agentTitleEventsDelta: number;
}): EffectiveWorkloadRates {
  const durationSec = Math.max(0.001, params.elapsedMs / 1000);
  const neighborBytesPerSec = params.neighborBytesDelta / durationSec;
  return {
    durationSec,
    neighborFramesDelta: params.neighborFramesDelta,
    neighborBytesDelta: params.neighborBytesDelta,
    neighborFramesPerSec: params.neighborFramesDelta / durationSec,
    neighborBytesPerSec,
    neighborMiBPerSec: neighborBytesPerSec / (1024 * 1024),
    agentTitleEventsDelta: params.agentTitleEventsDelta,
    agentTitleEventsPerSec: params.agentTitleEventsDelta / durationSec,
  };
}

export interface ForegroundCjkCheckResult {
  readonly token: string;
  readonly ptyMatched: boolean;
  readonly screenMatched: boolean;
  readonly imePreeditVerified?: boolean;
  readonly passed: boolean;
}

export function verifyForegroundCjkOutput(params: {
  readonly ptyText: string;
  readonly screenText: string;
  readonly expectedToken?: string;
  readonly imePreeditVerified?: boolean;
}): ForegroundCjkCheckResult {
  const token = params.expectedToken ?? FOREGROUND_CJK_PROBE_TOKEN;
  const ptyMatched = params.ptyText.includes(token);
  const screenMatched = params.screenText.includes(token);
  const imeOk = params.imePreeditVerified ?? true;
  return {
    token,
    ptyMatched,
    screenMatched,
    ...(params.imePreeditVerified !== undefined && {
      imePreeditVerified: params.imePreeditVerified,
    }),
    passed: ptyMatched && screenMatched && imeOk,
  };
}

const neighborCounterSchema = z.object({
  frames: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});

export type NeighborCounterSnapshot = z.infer<typeof neighborCounterSchema>;

export function readNeighborCounterFile(filePath: string): NeighborCounterSnapshot {
  if (!existsSync(filePath)) return { frames: 0, bytes: 0 };
  try {
    const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    const parsed = neighborCounterSchema.safeParse(raw);
    return parsed.success ? parsed.data : { frames: 0, bytes: 0 };
  } catch {
    // Ignore transient concurrent read failure; caller uses cumulative snapshots across window boundaries.
    return { frames: 0, bytes: 0 };
  }
}

export function readAgentCounterFile(filePath: string): number {
  if (!existsSync(filePath)) return 0;
  try {
    const value = Number(readFileSync(filePath, "utf8").trim());
    return Number.isFinite(value) && value >= 0 ? value : 0;
  } catch {
    // Ignore transient concurrent read failure.
    return 0;
  }
}

/**
 * Python PTY script for a background `In progress` agent terminal:
 * - Reports OSC 7501 `state=working:app=claude` on startup (without a `title=` field so OSC 0 titles drive projection).
 * - Emits 10 Hz OSC 0 braille spinner title frames while `controlPath` reads `"churn"`.
 */
export function buildAgentSpinnerScript(options: {
  readonly controlPath: string;
  readonly counterPath: string;
  readonly agentIndex: number;
  readonly intervalSec?: number;
}): string {
  const interval = options.intervalSec ?? 0.1;
  return [
    "import os, sys, time",
    `CONTROL = ${JSON.stringify(options.controlPath)}`,
    `COUNTER = ${JSON.stringify(options.counterPath)}`,
    `AGENT_INDEX = ${options.agentIndex}`,
    `INTERVAL = ${interval}`,
    'FRAMES = ["\\u280b", "\\u2819", "\\u2839", "\\u2838", "\\u283c", "\\u2834", "\\u2826", "\\u2827", "\\u2807", "\\u280f"]',
    "def read_mode():",
    "    try:",
    "        with open(CONTROL, 'r', encoding='utf-8') as f:",
    "            return f.read().strip()",
    "    except OSError:",
    "        return 'idle'",
    "def write_count(n):",
    "    tmp = f'{COUNTER}.tmp'",
    "    with open(tmp, 'w', encoding='utf-8') as f:",
    "        f.write(f'{n}\\n')",
    "    os.replace(tmp, COUNTER)",
    "write_count(0)",
    "sys.stdout.write('\\x1b]7501;state=working:app=claude\\x1b\\\\')",
    "sys.stdout.write(f'\\x1b]0;Implementing benchmark module {AGENT_INDEX}\\x07')",
    "sys.stdout.write(f'[agent-{AGENT_INDEX}] In progress session ready\\n')",
    "sys.stdout.flush()",
    "count = 0",
    "next_deadline = None",
    "while True:",
    "    mode = read_mode()",
    "    if mode == 'stop':",
    "        write_count(count)",
    "        sys.exit(0)",
    "    if mode == 'churn':",
    "        now = time.monotonic()",
    "        if next_deadline is None or now - next_deadline > 0.5:",
    "            next_deadline = now",
    "        frame = FRAMES[count % len(FRAMES)]",
    "        sys.stdout.write(f'\\x1b]0;{frame} Implementing benchmark module {AGENT_INDEX}\\x07')",
    "        sys.stdout.flush()",
    "        count += 1",
    "        write_count(count)",
    "        next_deadline += INTERVAL",
    "        delay = next_deadline - time.monotonic()",
    "        if delay > 0:",
    "            time.sleep(delay)",
    "    else:",
    "        next_deadline = None",
    "        time.sleep(0.04)",
    "",
  ].join("\n");
}

/**
 * Python PTY script for the foreground left neighbor pane:
 * - `"idle"`: completely silent.
 * - `"10hz"`: emits structured ANSI SGR status updates at 10 Hz.
 * - `"cjk-flood"`: streams high-throughput ANSI SGR + Chinese/Japanese/Korean/ASCII mixed chunks paced at ~50 MiB/s.
 */
export function buildNeighborWorkloadScript(options: {
  readonly controlPath: string;
  readonly counterPath: string;
  readonly cjkPayloadPath: string;
  readonly intervalSec?: number;
  readonly floodMiBPerSec?: number;
}): string {
  const interval = options.intervalSec ?? 0.1;
  const floodMiBPerSec = options.floodMiBPerSec ?? 50;
  return [
    "import json, os, sys, time",
    `CONTROL = ${JSON.stringify(options.controlPath)}`,
    `COUNTER = ${JSON.stringify(options.counterPath)}`,
    `PAYLOAD = ${JSON.stringify(options.cjkPayloadPath)}`,
    `INTERVAL = ${interval}`,
    `FLOOD_BYTES_PER_SEC = ${Math.max(1, Math.round(floodMiBPerSec * 1024 * 1024))}`,
    "def read_mode():",
    "    try:",
    "        with open(CONTROL, 'r', encoding='utf-8') as f:",
    "            return f.read().strip()",
    "    except OSError:",
    "        return 'idle'",
    "def write_stats(frames, total_bytes):",
    "    tmp = f'{COUNTER}.tmp'",
    "    with open(tmp, 'w', encoding='utf-8') as f:",
    "        json.dump({'frames': frames, 'bytes': total_bytes}, f)",
    "    os.replace(tmp, COUNTER)",
    "frames = 0",
    "total_bytes = 0",
    "write_stats(0, 0)",
    "out = sys.stdout.buffer",
    "out.write(b'[neighbor] ready\\n')",
    "out.flush()",
    "next_deadline = None",
    "flood_start = None",
    "flood_bytes = 0",
    "last_stats_at = 0.0",
    "stats_dirty = False",
    "payload_chunks = None",
    "chunk_idx = 0",
    "def load_chunks():",
    "    with open(PAYLOAD, 'rb') as f:",
    "        raw = f.read()",
    "    if not raw:",
    "        raw = b'\\n'",
    "    if len(raw) < 65536:",
    "        raw = raw * ((65536 // len(raw)) + 1)",
    "    return [raw[i:i + 65536] for i in range(0, len(raw), 65536)]",
    "while True:",
    "    mode = read_mode()",
    "    if mode == 'stop':",
    "        write_stats(frames, total_bytes)",
    "        sys.exit(0)",
    "    if mode == '10hz':",
    "        flood_start = None",
    "        if stats_dirty:",
    "            write_stats(frames, total_bytes)",
    "            stats_dirty = False",
    "        now = time.monotonic()",
    "        if next_deadline is None or now - next_deadline > 0.5:",
    "            next_deadline = now",
    "        line = (",
    "            f'\\x1b[38;2;120;180;255m[WB94_10HZ_FRAME {frames:06d}]\\x1b[0m '",
    "            f'\\x1b[38;2;160;230;170mstatus=streaming\\x1b[0m t={now:.3f}s\\n'",
    "        ).encode('utf-8')",
    "        out.write(line)",
    "        out.flush()",
    "        frames += 1",
    "        total_bytes += len(line)",
    "        write_stats(frames, total_bytes)",
    "        next_deadline += INTERVAL",
    "        delay = next_deadline - time.monotonic()",
    "        if delay > 0:",
    "            time.sleep(delay)",
    "    elif mode == 'cjk-flood':",
    "        next_deadline = None",
    "        if payload_chunks is None:",
    "            payload_chunks = load_chunks()",
    "        if flood_start is None:",
    "            flood_start = time.monotonic()",
    "            flood_bytes = 0",
    "            last_stats_at = 0.0",
    "        chunk = payload_chunks[chunk_idx % len(payload_chunks)]",
    "        chunk_idx += 1",
    "        out.write(chunk)",
    "        out.flush()",
    "        frames += 1",
    "        total_bytes += len(chunk)",
    "        flood_bytes += len(chunk)",
    "        stats_dirty = True",
    "        now = time.monotonic()",
    "        if last_stats_at == 0.0 or now - last_stats_at >= 0.05:",
    "            write_stats(frames, total_bytes)",
    "            last_stats_at = now",
    "            stats_dirty = False",
    "        target_at = flood_start + (flood_bytes / FLOOD_BYTES_PER_SEC)",
    "        ahead = target_at - now",
    "        if ahead > 0.0005:",
    "            time.sleep(ahead)",
    "        elif now - target_at > 0.1:",
    "            flood_start = now",
    "            flood_bytes = 0",
    "    else:",
    "        next_deadline = None",
    "        flood_start = None",
    "        if stats_dirty:",
    "            write_stats(frames, total_bytes)",
    "            stats_dirty = False",
    "        time.sleep(0.04)",
    "",
  ].join("\n");
}
