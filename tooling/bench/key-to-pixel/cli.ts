// SIGO-177 same-machine key-to-pixel benchmark. Run from the repo root; requires macOS, Xcode Command Line Tools (swiftc), and Node.js per .nvmrc.
// See README.md in this directory for instructions.
//
//   node tooling/bench/key-to-pixel/cli.ts preflight
//   node tooling/bench/key-to-pixel/cli.ts run --terminal ghostty --font 'Menlo 14'
//   node tooling/bench/key-to-pixel/cli.ts report --calibration .scratch/key-to-pixel/slowmo.json
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { z } from "zod";

import { parseCalibrations, type Calibration } from "./calibration.ts";
import type { DetectOptions } from "./detect.ts";
import { createSampleHealthMonitor } from "./health.ts";
import {
  detectResponsibleApp,
  imeGateError,
  permissionHints,
  preflightSchema,
  type PreflightResult,
} from "./preflight.ts";
import { renderReport, type ReportEnv } from "./report.ts";
import { parseRunFile, sampleSchema, type RunFile } from "./run-file.ts";

const HERE = import.meta.dirname;
const OUT_DIR = resolve(".scratch/key-to-pixel");
const RUNS_DIR = join(OUT_DIR, "runs");

// Four reference terminals; for Sigo prefer sigo-target.ts (headed Chromium, isolated core), the bundle ID here is the dev Electron build
const TERMINALS: Record<string, { bundleId: string }> = {
  ghostty: { bundleId: "com.mitchellh.ghostty" },
  vscode: { bundleId: "com.microsoft.VSCode" },
  herdr: { bundleId: "dev.herdr.app" },
  sigo: { bundleId: "com.github.Electron" },
};

const DEFAULT_DETECT: DetectOptions = { minChangedPixels: 20, timeoutMs: 500 };

const envLineSchema = z.object({
  type: z.literal("env"),
  refreshHz: z.number(),
  display: z.string(),
  window: z.object({ width: z.number(), height: z.number() }),
  appVersion: z.string(),
});

const sampleLineSchema = sampleSchema.extend({ type: z.literal("sample") });

function sh(command: string, args: readonly string[]): string {
  return execFileSync(command, args, { encoding: "utf8" }).trim();
}

// Cache compiled helper binary by source hash; rebuilds automatically when capture.swift changes
async function helperBinary(): Promise<string> {
  const source = join(HERE, "capture.swift");
  const hash = createHash("sha256")
    .update(await readFile(source))
    .digest("hex")
    .slice(0, 12);
  const binary = join(OUT_DIR, "bin", `k2p-capture-${hash}`);
  if (!existsSync(binary)) {
    await mkdir(join(OUT_DIR, "bin"), { recursive: true });
    console.error("编译采集端…");
    sh("swiftc", ["-O", "-parse-as-library", source, "-o", binary]);
  }
  return binary;
}

async function preflight(prompt = false): Promise<PreflightResult> {
  const args = prompt ? ["--preflight", "--prompt"] : ["--preflight"];
  const parsed = preflightSchema.safeParse(JSON.parse(sh(await helperBinary(), args)) as unknown);
  if (!parsed.success) throw new Error("采集端 preflight 输出格式不对");
  return parsed.data;
}

function collectPermissionHints(p: PreflightResult): string[] {
  if (p.screenCapture && p.accessibility && p.postEvents) return [];
  return permissionHints(p, detectResponsibleApp());
}

async function runCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      terminal: { type: "string" },
      "bundle-id": { type: "string" },
      // Disambiguate by PID when multiple instances share a bundle ID (daily Electron vs prototype / dev build), SIGO-190
      pid: { type: "string" },
      samples: { type: "string", default: "120" },
      warmup: { type: "string", default: "5" },
      window: { type: "string", default: "1200x800" },
      roi: { type: "string" },
      "title-inset": { type: "string" },
      font: { type: "string", default: "未记录" },
      "app-version": { type: "string" },
      "allow-ime": { type: "boolean", default: false },
      // Input source ID the helper selects once the target is frontmost (per-app IMEs switch back on activation), SIGO-346
      "select-input-source": { type: "string" },
      output: { type: "string" },
    },
  });
  const terminal = values.terminal;
  const known = terminal ? TERMINALS[terminal] : undefined;
  const bundleId = values["bundle-id"] ?? known?.bundleId;
  if (!terminal || (!bundleId && !values.pid))
    throw new Error(
      `--terminal 取 ${Object.keys(TERMINALS).join(" / ")}，或另给 --bundle-id / --pid`,
    );

  const permissions = await preflight();
  const hints = collectPermissionHints(permissions);
  if (hints.length > 0) throw new Error(hints.join("\n"));
  // The preflight reads the input source of the shell running this command; with --select-input-source the helper
  // selects and checks the source in the target's own context before every key instead.
  const imeError = imeGateError(
    permissions,
    values["allow-ime"] || values["select-input-source"] !== undefined,
  );
  if (imeError) throw new Error(imeError);

  const helperArgs = [
    ...(values.pid ? ["--pid", values.pid] : ["--bundle-id", bundleId ?? ""]),
    "--samples",
    values.samples,
    "--warmup",
    values.warmup,
  ];
  helperArgs.push("--window", values.window);
  if (values.roi) helperArgs.push("--roi", values.roi);
  if (values["title-inset"]) helperArgs.push("--title-inset", values["title-inset"]);
  if (values["select-input-source"])
    helperArgs.push("--select-input-source", values["select-input-source"]);

  console.error(`3 秒后切到 ${terminal} 并开始注入按键，期间不要动键盘鼠标…`);
  await new Promise((r) => setTimeout(r, 3000));

  const child = spawn(await helperBinary(), helperArgs, { stdio: ["ignore", "pipe", "inherit"] });
  let env: z.infer<typeof envLineSchema> | undefined;
  const samples: RunFile["samples"] = [];
  const health = createSampleHealthMonitor(DEFAULT_DETECT);
  let earlyAbort: string | null = null;
  for await (const line of createInterface({ input: child.stdout })) {
    const raw = JSON.parse(line) as unknown;
    const asEnv = envLineSchema.safeParse(raw);
    if (asEnv.success) {
      env = asEnv.data;
      continue;
    }
    const asSample = sampleLineSchema.safeParse(raw);
    if (!asSample.success) throw new Error(`采集端输出了无法识别的行：${line.slice(0, 120)}`);
    const { type: _type, ...sample } = asSample.data;
    samples.push(sample);
    const failure = health.push(sample);
    if (failure) {
      earlyAbort = failure;
      child.kill("SIGTERM");
      break;
    }
    if (sample.index % 20 === 0) console.error(`  样本 ${sample.index}`);
  }
  const code = await new Promise<number | null>((resolveClose) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolveClose(child.exitCode);
      return;
    }
    const timer = earlyAbort
      ? setTimeout(() => {
          child.kill("SIGKILL");
        }, 2000)
      : null;
    child.once("close", (exitCode) => {
      if (timer) clearTimeout(timer);
      resolveClose(exitCode);
    });
  });
  if (earlyAbort) throw new Error(earlyAbort);
  if (code !== 0) throw new Error(`采集端退出码 ${code}`);
  if (!env) throw new Error("采集端没有输出环境行");

  const refreshHz = env.refreshHz;
  const run: RunFile = {
    meta: {
      terminal,
      appVersion:
        values["app-version"] ??
        (terminal === "sigo"
          ? `git ${sh("git", ["rev-parse", "--short", "HEAD"])}`
          : env.appVersion),
      refreshHz,
      display: env.display,
      window: env.window,
      font: values.font,
      command: [
        "node tooling/bench/key-to-pixel/cli.ts run",
        ...argv.map((a) => (/\s/.test(a) ? `'${a}'` : a)),
      ].join(" "),
      startedAt: new Date().toISOString(),
    },
    samples,
  };
  const output = values.output ?? join(RUNS_DIR, `${terminal}-${refreshHz}hz.json`);
  await mkdir(resolve(output, ".."), { recursive: true });
  await writeFile(output, `${JSON.stringify(run)}\n`);
  console.error(`写入 ${output}（${samples.length} 个样本，${refreshHz} Hz）`);
}

function reportEnv(): ReportEnv {
  const os = `macOS ${sh("sw_vers", ["-productVersion"])} (${sh("sw_vers", ["-buildVersion"])})`;
  return {
    machine: sh("sysctl", ["-n", "hw.model"]),
    os,
    sigoCommit: sh("git", ["rev-parse", "--short", "HEAD"]),
  };
}

async function reportCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      runs: { type: "string", default: RUNS_DIR },
      calibration: { type: "string" },
      "min-changed-pixels": { type: "string" },
      "timeout-ms": { type: "string" },
      output: { type: "string", default: join(OUT_DIR, "report.md") },
    },
  });
  const files = (await readdir(values.runs)).filter((f) => f.endsWith(".json")).toSorted();
  const runs = await Promise.all(
    files.map(async (f) => parseRunFile(await readFile(join(values.runs, f), "utf8"))),
  );
  if (runs.length === 0) throw new Error(`${values.runs} 下没有测量文件`);
  const calibrations: Calibration[] = values.calibration
    ? parseCalibrations(await readFile(values.calibration, "utf8"))
    : [];
  const detect: DetectOptions = {
    minChangedPixels: Number(values["min-changed-pixels"] ?? DEFAULT_DETECT.minChangedPixels),
    timeoutMs: Number(values["timeout-ms"] ?? DEFAULT_DETECT.timeoutMs),
  };
  await writeFile(values.output, renderReport(runs, reportEnv(), detect, calibrations));
  console.error(`写入 ${values.output}`);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "preflight") {
    const { values } = parseArgs({
      args: rest,
      options: {
        prompt: { type: "boolean", default: false },
      },
    });
    const p = await preflight(values.prompt);
    console.log(JSON.stringify(p));
    const hints = collectPermissionHints(p);
    for (const hint of hints) console.error(hint);
    const imeWarn = imeGateError(p, false);
    if (imeWarn) console.error(`提示：${imeWarn}`);
    process.exitCode = hints.length > 0 ? 1 : 0;
  } else if (command === "run") await runCommand(rest);
  else if (command === "report") await reportCommand(rest);
  else throw new Error("用法：cli.ts preflight [--prompt] | run --terminal <名> | report");
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
