import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const executable = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL("../../apps/cli/dist-bin/sigo", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "sigo-startup-"));
const budgetMs = 100;
const sampleCount = 30;
const nearestRank = (samples, percentile) => samples[Math.ceil(samples.length * percentile) - 1];

try {
  const lines = [
    `Sigo startup on ${process.platform}/${process.arch}, ${statSync(executable).size} bytes.`,
    `Fresh unlinked state per invocation. ${sampleCount} serial launches per command, nearest-rank percentiles.`,
  ];
  let passed = true;
  for (const command of ["--help", "status"]) {
    const samples = [];
    for (let sample = 0; sample < sampleCount; sample++) {
      const state = mkdtempSync(join(root, "sample-"));
      const env = {
        PATH: process.env.PATH,
        HOME: state,
        XDG_CONFIG_HOME: state,
        XDG_CACHE_HOME: state,
        XDG_DATA_HOME: state,
        XDG_RUNTIME_DIR: state,
        XDG_STATE_HOME: state,
        SIGO_STATE_DIR: join(state, "sigo"),
      };
      const start = performance.now();
      const result = spawnSync(executable, [command], {
        cwd: state,
        env,
        encoding: "utf8",
        timeout: 5_000,
      });
      samples.push(performance.now() - start);
      if (result.status !== 0)
        throw new Error(
          `sigo ${command} exited ${result.status}: ${result.error?.message ?? result.stderr}`,
        );
    }
    samples.sort((first, second) => first - second);
    const p50 = nearestRank(samples, 0.5);
    const p95 = nearestRank(samples, 0.95);
    lines.push(
      `sigo ${command}: p50=${p50.toFixed(1)} ms, p95=${p95.toFixed(1)} ms (median budget ${budgetMs} ms)`,
    );
    if (p50 > budgetMs) passed = false;
  }
  const summary = `${lines.join("\n")}\n`;
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, "\n```text\n" + summary + "```\n");
  if (!passed) process.exitCode = 1;
} finally {
  rmSync(root, { recursive: true, force: true });
}
