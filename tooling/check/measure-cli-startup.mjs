import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

let executableArg;
let budgetP50Ms = 100;
let budgetP99Ms;
let deltaBudgetP50Ms = 2;
let deltaBudgetP99Ms = 10;
let sampleCount = 30;
let warmupCount = 0;
let commands = ["--help", "status"];
let baselineArg;

const cliArgs = process.argv.slice(2);
for (let i = 0; i < cliArgs.length; i++) {
  const arg = cliArgs[i];
  if (arg === "--budget-p50") {
    budgetP50Ms = Number(cliArgs[++i]);
  } else if (arg === "--budget-p99") {
    budgetP99Ms = Number(cliArgs[++i]);
  } else if (arg === "--delta-budget-p50") {
    deltaBudgetP50Ms = Number(cliArgs[++i]);
  } else if (arg === "--delta-budget-p99") {
    deltaBudgetP99Ms = Number(cliArgs[++i]);
  } else if (arg === "--samples") {
    sampleCount = Number(cliArgs[++i]);
  } else if (arg === "--warmup") {
    warmupCount = Number(cliArgs[++i]);
  } else if (arg === "--commands") {
    commands = cliArgs[++i]
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  } else if (arg === "--baseline") {
    baselineArg = cliArgs[++i];
  } else if (!arg.startsWith("-") && executableArg === undefined) {
    executableArg = arg;
  } else {
    throw new Error(`Unknown option: ${arg}`);
  }
}

const executable = executableArg
  ? resolve(executableArg)
  : fileURLToPath(new URL("../../apps/cli/dist-bin/sigo", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "sigo-startup-"));
const nearestRank = (samples, percentile) => samples[Math.ceil(samples.length * percentile) - 1];
const FLOOR_FALLBACK_THRESHOLD_MS = 2;

function resolveBaseline(workDir) {
  if (!baselineArg) return undefined;
  if (baselineArg !== "auto") return resolve(baselineArg);
  if (process.platform === "linux") return "/bin/true";
  const source = join(workDir, "trivial.c");
  const binary = join(workDir, "trivial");
  writeFileSync(source, "int main(void) { return 0; }\n");
  try {
    execFileSync("cc", ["-O2", source, "-o", binary], { stdio: "ignore" });
    return binary;
  } catch {
    return "/usr/bin/true";
  }
}

function makeEnv(state) {
  return {
    PATH: process.env.PATH,
    HOME: state,
    XDG_CONFIG_HOME: state,
    XDG_CACHE_HOME: state,
    XDG_DATA_HOME: state,
    XDG_RUNTIME_DIR: state,
    XDG_STATE_HOME: state,
    SIGO_STATE_DIR: join(state, "sigo"),
  };
}

function launchOnce(bin, args, cwd, env) {
  const start = performance.now();
  const result = spawnSync(bin, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: 5_000,
  });
  const elapsed = performance.now() - start;
  if (result.status !== 0) {
    throw new Error(
      `${bin} ${args.join(" ")} exited ${result.status}: ${result.error?.message ?? result.stderr}`,
    );
  }
  return elapsed;
}

try {
  const baseline = resolveBaseline(root);
  for (let w = 0; w < warmupCount; w++) {
    const state = mkdtempSync(join(root, "warmup-"));
    const env = makeEnv(state);
    for (const command of commands) {
      launchOnce(executable, [command], state, env);
    }
    if (baseline) launchOnce(baseline, [], state, env);
  }

  const lines = [
    `Sigo startup on ${process.platform}/${process.arch}, ${statSync(executable).size} bytes.`,
    `Fresh unlinked state per invocation. ${sampleCount} serial launches per command${warmupCount ? ` (${warmupCount} warm-up excluded)` : ""}, nearest-rank percentiles.`,
  ];
  let passed = true;
  for (const command of commands) {
    const samples = [];
    const baselineSamples = [];
    const deltas = [];
    for (let sample = 0; sample < sampleCount; sample++) {
      const state = mkdtempSync(join(root, "sample-"));
      const env = makeEnv(state);
      if (baseline) {
        const floor = launchOnce(baseline, [], state, env);
        const measured = launchOnce(executable, [command], state, env);
        baselineSamples.push(floor);
        samples.push(measured);
        deltas.push(measured - floor);
      } else {
        samples.push(launchOnce(executable, [command], state, env));
      }
    }
    samples.sort((first, second) => first - second);
    const p50 = nearestRank(samples, 0.5);
    const p95 = nearestRank(samples, 0.95);
    const p99 = nearestRank(samples, 0.99);

    if (baseline) {
      baselineSamples.sort((first, second) => first - second);
      deltas.sort((first, second) => first - second);
      const floorP50 = nearestRank(baselineSamples, 0.5);
      const deltaP50 = nearestRank(deltas, 0.5);
      const deltaP99 = nearestRank(deltas, 0.99);
      const usePairedGate = floorP50 > FLOOR_FALLBACK_THRESHOLD_MS;
      lines.push(
        usePairedGate
          ? `sigo ${command}: p50=${p50.toFixed(2)} ms, p95=${p95.toFixed(2)} ms, p99=${p99.toFixed(2)} ms | floor p50=${floorP50.toFixed(2)} ms (> ${FLOOR_FALLBACK_THRESHOLD_MS} ms), paired delta p50=${deltaP50.toFixed(2)} ms (budget ${deltaBudgetP50Ms} ms), p99=${deltaP99.toFixed(2)} ms (budget ${deltaBudgetP99Ms} ms)`
          : `sigo ${command}: p50=${p50.toFixed(2)} ms, p95=${p95.toFixed(2)} ms, p99=${p99.toFixed(2)} ms | floor p50=${floorP50.toFixed(2)} ms (budget p50=${budgetP50Ms} ms${budgetP99Ms !== undefined ? `, p99=${budgetP99Ms} ms` : ""})`,
      );
      if (usePairedGate) {
        if (deltaP50 > deltaBudgetP50Ms || deltaP99 > deltaBudgetP99Ms) passed = false;
      } else {
        if (p50 > budgetP50Ms || (budgetP99Ms !== undefined && p99 > budgetP99Ms)) passed = false;
      }
    } else {
      const budgetDesc =
        budgetP99Ms !== undefined
          ? `budget p50=${budgetP50Ms} ms, p99=${budgetP99Ms} ms`
          : `median budget ${budgetP50Ms} ms`;
      lines.push(
        `sigo ${command}: p50=${p50.toFixed(1)} ms, p95=${p95.toFixed(1)} ms, p99=${p99.toFixed(1)} ms (${budgetDesc})`,
      );
      if (p50 > budgetP50Ms || (budgetP99Ms !== undefined && p99 > budgetP99Ms)) passed = false;
    }
  }
  const summary = `${lines.join("\n")}\n`;
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, "\n```text\n" + summary + "```\n");
  if (!passed) process.exitCode = 1;
} finally {
  rmSync(root, { recursive: true, force: true });
}
