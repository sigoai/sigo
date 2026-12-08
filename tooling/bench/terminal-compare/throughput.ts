// Throughput, multi-pane helper, and CPU sampling CLI (SIGO-318).
//
//   node tooling/bench/terminal-compare/throughput.ts prepare --dir <dir>
//   node tooling/bench/terminal-compare/throughput.ts move --pid <PID> --move-to x,y --window 1200x800
//   node tooling/bench/terminal-compare/throughput.ts run --terminal ghostty|sigo --payload seq|cjk --command "..." --output <json>
//   node tooling/bench/terminal-compare/throughput.ts cpu --pid <PID> --duration-ms 30000 --output <json>
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { z } from "zod";

import { SEQ_2M_BYTES } from "./bench-env.ts";
import { startCpuMonitor, type CpuMonitorReport } from "./cpu-monitor.ts";
import {
  detectThroughputRun,
  summarizeThroughputRuns,
  throughputFrameSchema,
  type ThroughputSample,
} from "./detect-throughput.ts";
import { DEFAULT_CJK_SGR_BYTES, endMarkerSequence, writeSgrCjkPayload } from "./payload.ts";

const HERE = import.meta.dirname;
const OUT_DIR = resolve(".scratch/terminal-compare");

const TERMINALS: Record<string, { readonly bundleId: string }> = {
  ghostty: { bundleId: "com.mitchellh.ghostty" },
  sigo: { bundleId: "com.github.Electron" },
};

const envLineSchema = z.object({
  type: z.literal("env"),
  refreshHz: z.number(),
  display: z.string(),
  window: z.object({ width: z.number(), height: z.number() }),
  appVersion: z.string(),
});

const runLineSchema = z.object({
  type: z.literal("run"),
  index: z.number().int().nonnegative(),
  startedAtNs: z.number(),
  frames: z.array(throughputFrameSchema),
});

function sh(command: string, args: readonly string[]): string {
  return execFileSync(command, args, { encoding: "utf8" }).trim();
}

async function helperBinary(): Promise<string> {
  const source = join(HERE, "capture-throughput.swift");
  const hash = createHash("sha256")
    .update(await readFile(source))
    .digest("hex")
    .slice(0, 12);
  const binary = join(OUT_DIR, "bin", `throughput-capture-${hash}`);
  if (!existsSync(binary)) {
    await mkdir(join(OUT_DIR, "bin"), { recursive: true });
    console.error("编译吞吐采集端…");
    sh("swiftc", ["-O", "-parse-as-library", source, "-o", binary]);
  }
  return binary;
}

/** Prepare deterministic payload files and runner scripts (including PTY exit duration probe and trailing end color bar). */
async function prepareCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: "string", default: join(OUT_DIR, "payloads") },
      bytes: { type: "string", default: String(DEFAULT_CJK_SGR_BYTES) },
    },
  });
  const dir = resolve(values.dir);
  const targetBytes = Number(values.bytes);
  await mkdir(dir, { recursive: true });

  const cjkPath = join(dir, "sgr-cjk-50mb.txt");
  const markerPath = join(dir, "end-marker.txt");
  const ptyLogPath = join(dir, "pty-done.log");
  const seqScript = join(dir, "run-seq.sh");
  const cjkScript = join(dir, "run-cjk.sh");
  const loopScript = join(dir, "loop-cjk.sh");

  const meta = await writeSgrCjkPayload(cjkPath, targetBytes);
  await writeFile(markerPath, endMarkerSequence(6, 80), "utf8");
  await writeFile(ptyLogPath, "", "utf8");

  // Record an accurate monotonic clock with python3 to measure command PTY write completion time separately against screen visibility time.
  const makeRunner = (body: string) =>
    [
      "#!/bin/sh",
      `t0=$(python3 -c 'import time; print(time.time_ns())')`,
      body,
      `t1=$(python3 -c 'import time; print(time.time_ns())')`,
      `python3 -c "print(f'{($t1-$t0)/1e6:.2f}')" >> "${ptyLogPath}"`,
      `cat "${markerPath}"`,
      "",
    ].join("\n");

  await writeFile(seqScript, makeRunner("seq 1 2000000"), "utf8");
  await writeFile(cjkScript, makeRunner(`cat "${cjkPath}"`), "utf8");
  await writeFile(
    loopScript,
    ["#!/bin/sh", "while :; do", `  cat "${cjkPath}"`, "done", ""].join("\n"),
    "utf8",
  );
  await Promise.all([chmod(seqScript, 0o755), chmod(cjkScript, 0o755), chmod(loopScript, 0o755)]);

  const manifest = {
    dir,
    seq: { script: seqScript, bytes: SEQ_2M_BYTES, lines: 2_000_000 },
    cjk: { script: cjkScript, file: cjkPath, bytes: meta.bytes, lines: meta.lines },
    loop: { script: loopScript },
    marker: markerPath,
    ptyLog: ptyLogPath,
  };
  await writeFile(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(manifest, null, 2));
}

async function moveCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      terminal: { type: "string" },
      "bundle-id": { type: "string" },
      pid: { type: "string" },
      window: { type: "string", default: "1200x800" },
      "move-to": { type: "string" },
    },
  });
  const known = values.terminal ? TERMINALS[values.terminal] : undefined;
  const bundleId = values["bundle-id"] ?? known?.bundleId;
  if (!values.pid && !bundleId) throw new Error("需要 --pid 或 --terminal / --bundle-id");
  const args = [
    "--move-only",
    ...(values.pid ? ["--pid", values.pid] : ["--bundle-id", bundleId ?? ""]),
    "--window",
    values.window,
    ...(values["move-to"] ? ["--move-to", values["move-to"]] : []),
  ];
  console.log(sh(await helperBinary(), args));
}

async function cpuCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      pid: { type: "string" },
      "duration-ms": { type: "string", default: "15000" },
      "interval-ms": { type: "string", default: "200" },
      output: { type: "string" },
    },
  });
  const pid = Number(values.pid);
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("需要合法的 --pid");
  const monitor = startCpuMonitor(pid, Number(values["interval-ms"]));
  await new Promise((r) => setTimeout(r, Number(values["duration-ms"])));
  const report = await monitor.stop();
  if (values.output) {
    await mkdir(resolve(values.output, ".."), { recursive: true });
    await writeFile(values.output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  console.log(
    JSON.stringify(
      {
        rootPid: report.rootPid,
        total: report.total,
        renderer: report.renderer,
        gpu: report.gpu,
      },
      null,
      2,
    ),
  );
}

async function runCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      terminal: { type: "string" },
      "bundle-id": { type: "string" },
      pid: { type: "string" },
      payload: { type: "string" },
      "payload-bytes": { type: "string" },
      "pty-log": { type: "string" },
      command: { type: "string" },
      runs: { type: "string", default: "5" },
      warmup: { type: "string", default: "1" },
      window: { type: "string", default: "1200x800" },
      "move-to": { type: "string" },
      roi: { type: "string" },
      "title-inset": { type: "string" },
      "timeout-ms": { type: "string", default: "120000" },
      "min-marker-pixels": { type: "string", default: "1500" },
      output: { type: "string" },
    },
  });

  const terminal = values.terminal;
  const known = terminal ? TERMINALS[terminal] : undefined;
  const bundleId = values["bundle-id"] ?? known?.bundleId;
  if (!terminal || (!bundleId && !values.pid)) {
    throw new Error("需要 --terminal ghostty|sigo 与 --pid（或默认 bundle-id）");
  }
  if (!values.command || !values.payload) {
    throw new Error("需要 --payload seq|cjk 与 --command <命令>");
  }

  const ptyLogPath = values["pty-log"];
  if (ptyLogPath) await writeFile(ptyLogPath, "", "utf8");

  const targetPid = values.pid ? Number(values.pid) : undefined;
  const cpuMonitor = targetPid ? startCpuMonitor(targetPid, 200) : undefined;

  const helperArgs = [
    ...(values.pid ? ["--pid", values.pid] : ["--bundle-id", bundleId ?? ""]),
    "--runs",
    values.runs,
    "--warmup",
    values.warmup,
    "--window",
    values.window,
    "--command",
    values.command,
    "--timeout-ms",
    values["timeout-ms"],
    "--min-marker-pixels",
    values["min-marker-pixels"],
    ...(values["move-to"] ? ["--move-to", values["move-to"]] : []),
    ...(values.roi ? ["--roi", values.roi] : []),
    ...(values["title-inset"] ? ["--title-inset", values["title-inset"]] : []),
  ];

  console.error(`2 秒后开始吞吐测试：${terminal} / ${values.payload}…`);
  await new Promise((r) => setTimeout(r, 2000));

  const child = spawn(await helperBinary(), helperArgs, { stdio: ["ignore", "pipe", "inherit"] });
  let env: z.infer<typeof envLineSchema> | undefined;
  const samples: ThroughputSample[] = [];

  for await (const line of createInterface({ input: child.stdout })) {
    const raw = JSON.parse(line) as unknown;
    const asEnv = envLineSchema.safeParse(raw);
    if (asEnv.success) {
      env = asEnv.data;
      continue;
    }
    const asRun = runLineSchema.safeParse(raw);
    if (!asRun.success) throw new Error(`采集端输出格式无法识别：${line.slice(0, 120)}`);
    samples.push({ startedAtNs: asRun.data.startedAtNs, frames: asRun.data.frames });
    console.error(`  完成第 ${asRun.data.index + 1} 轮（${asRun.data.frames.length} 帧）`);
  }

  const code = await new Promise<number | null>((r) => child.on("close", r));
  const cpu: CpuMonitorReport | undefined = cpuMonitor ? await cpuMonitor.stop() : undefined;
  if (code !== 0) throw new Error(`采集端退出码 ${code}`);
  if (!env) throw new Error("采集端未输出 env 行");

  // Read each run's own command exit duration (skipping warmup runs).
  const warmup = Number(values.warmup);
  const ptyLines = ptyLogPath
    ? (await readFile(ptyLogPath, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(Number)
        .slice(warmup)
    : [];

  const enrichedSamples: ThroughputSample[] = samples.map((sample, index) => {
    const ptyDoneMs = ptyLines[index];
    return ptyDoneMs !== undefined && Number.isFinite(ptyDoneMs)
      ? { ...sample, ptyDoneMs }
      : sample;
  });

  const detectOptions = {
    minMarkerPixels: Number(values["min-marker-pixels"]),
    timeoutMs: Number(values["timeout-ms"]),
  };
  const detections = enrichedSamples.map((s) => detectThroughputRun(s, detectOptions));
  const durations = detections.flatMap((d) => (d.kind === "done" ? [d.durationMs] : []));
  const payloadBytes = values["payload-bytes"]
    ? Number(values["payload-bytes"])
    : values.payload === "seq"
      ? SEQ_2M_BYTES
      : DEFAULT_CJK_SGR_BYTES;
  const summary =
    durations.length > 0 ? summarizeThroughputRuns(durations, payloadBytes) : undefined;

  const result = {
    meta: {
      terminal,
      payload: values.payload,
      payloadBytes,
      appVersion:
        terminal === "sigo" ? `git ${sh("git", ["rev-parse", "--short", "HEAD"])}` : env.appVersion,
      refreshHz: env.refreshHz,
      display: env.display,
      window: env.window,
      command: values.command,
      startedAt: new Date().toISOString(),
    },
    summary,
    detections,
    ...(cpu && { cpu }),
    samples: enrichedSamples,
  };

  const output = values.output ?? join(OUT_DIR, "throughput", `${terminal}-${values.payload}.json`);
  await mkdir(resolve(output, ".."), { recursive: true });
  await writeFile(output, `${JSON.stringify(result)}\n`, "utf8");
  const fileStat = await stat(output);
  console.error(
    `写入 ${output}（${(fileStat.size / 1024).toFixed(1)} KB），有效 ${durations.length}/${samples.length}，中位 ${summary ? `${summary.medianMs.toFixed(1)} ms (${summary.medianMiBPerSec.toFixed(1)} MiB/s)` : "无"}`,
  );
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "prepare") await prepareCommand(rest);
  else if (command === "move") await moveCommand(rest);
  else if (command === "cpu") await cpuCommand(rest);
  else if (command === "run") await runCommand(rest);
  else throw new Error("用法：throughput.ts prepare | move | cpu | run ...");
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
