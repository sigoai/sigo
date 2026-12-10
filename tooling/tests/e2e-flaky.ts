#!/usr/bin/env node
// Repeat a Playwright spec multiple times and summarize per-test pass counts and deduplicated failure reasons.
//
//   pnpm e2e:flaky <spec> [--repeat N] [playwright args...]
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const DEFAULT_REPEAT = 5;
const USAGE = "Usage: pnpm e2e:flaky <spec> [--repeat N] [playwright args...]";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_CONFIG = join(REPO_ROOT, "tooling/tests/playwright.config.ts");
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

const FLAGS_WITH_VALUE = new Set([
  "-c",
  "--config",
  "-g",
  "--grep",
  "--grep-invert",
  "-j",
  "--workers",
  "--project",
  "--reporter",
  "--add-reporter",
  "--retries",
  "--timeout",
  "--output",
  "--shard",
  "--max-failures",
  "--browser",
  "--repeat-each",
]);

const repeatSchema = z.coerce.number().int().positive();

const playwrightErrorSchema = z.object({
  message: z.string().optional(),
  stack: z.string().optional(),
});

const playwrightResultSchema = z.object({
  status: z.string(),
  error: playwrightErrorSchema.optional(),
  errors: z.array(playwrightErrorSchema).optional(),
});

const playwrightTestSchema = z.object({
  projectName: z.string().optional(),
  status: z.string(),
  results: z.array(playwrightResultSchema),
});

const playwrightSpecSchema = z.object({
  title: z.string(),
  tests: z.array(playwrightTestSchema),
});

type PlaywrightSuite = {
  title: string;
  specs?: z.infer<typeof playwrightSpecSchema>[] | undefined;
  suites?: PlaywrightSuite[] | undefined;
};

const playwrightSuiteSchema: z.ZodType<PlaywrightSuite> = z.lazy(() =>
  z.object({
    title: z.string(),
    specs: z.array(playwrightSpecSchema).optional(),
    suites: z.array(playwrightSuiteSchema).optional(),
  }),
);

const playwrightReportSchema = z.object({
  suites: z.array(playwrightSuiteSchema).default([]),
  errors: z.array(playwrightErrorSchema).default([]),
});

type ParsedArgs = {
  help: boolean;
  repeat: number;
  hasConfig: boolean;
  hasRetries: boolean;
  passthrough: string[];
};

type TestStats = {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  reasons: Map<string, number>;
};

function parseRepeat(raw: string | undefined): number {
  const parsed = repeatSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid --repeat value "${raw ?? ""}": expected a positive integer.`);
  }
  return parsed.data;
}

function parseCliArgs(rawArgs: readonly string[]): ParsedArgs {
  const args = rawArgs[0] === "--" ? rawArgs.slice(1) : [...rawArgs];
  let repeat = DEFAULT_REPEAT;
  let hasConfig = false;
  let hasRetries = false;
  let hasSpec = false;
  const passthrough: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "-h" || arg === "--help") {
      return { help: true, repeat, hasConfig, hasRetries, passthrough };
    }
    if (arg === "--repeat") {
      repeat = parseRepeat(args[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith("--repeat=")) {
      repeat = parseRepeat(arg.slice("--repeat=".length));
      continue;
    }
    if (arg === "-c" || arg === "--config" || arg.startsWith("--config=")) {
      hasConfig = true;
    }
    if (arg === "--retries" || arg.startsWith("--retries=")) {
      hasRetries = true;
    }
    if (FLAGS_WITH_VALUE.has(arg)) {
      passthrough.push(arg);
      const next = args[i + 1];
      if (next !== undefined) {
        passthrough.push(next);
        i += 1;
      }
      continue;
    }
    if (!arg.startsWith("-")) {
      hasSpec = true;
    }
    passthrough.push(arg);
  }

  if (!hasSpec) {
    throw new Error(USAGE);
  }

  return { help: false, repeat, hasConfig, hasRetries, passthrough };
}

function normalizeFailureReason(raw: string | undefined, fallbackStatus: string): string {
  if (!raw) return `Failed with status: ${fallbackStatus}`;
  const cleaned = raw.replace(ANSI_PATTERN, "");
  const lines: string[] = [];
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/\s+/g, " ");
    if (line.length === 0) continue;
    if (line.startsWith("Call log:") || /^(?:>\s*)?\d+\s*\|/.test(line) || /^at\s+/.test(line)) {
      break;
    }
    lines.push(line);
    if (lines.length >= 4) break;
  }
  return lines.length > 0 ? lines.join(" | ") : `Failed with status: ${fallbackStatus}`;
}

function incrementCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function recordReport(
  report: z.infer<typeof playwrightReportSchema>,
  statsByTest: Map<string, TestStats>,
  runErrors: Map<string, number>,
): boolean {
  let sawFailure = false;

  for (const error of report.errors) {
    sawFailure = true;
    incrementCount(runErrors, normalizeFailureReason(error.message ?? error.stack, "error"));
  }

  function visitSuite(suite: PlaywrightSuite, parents: readonly string[]): void {
    const ancestry = suite.title.length > 0 ? [...parents, suite.title] : [...parents];
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        const prefix = test.projectName ? `[${test.projectName}] ` : "";
        const label = `${prefix}${[...ancestry, spec.title].filter(Boolean).join(" > ")}`;
        let stats = statsByTest.get(label);
        if (!stats) {
          stats = { passed: 0, failed: 0, skipped: 0, total: 0, reasons: new Map() };
          statsByTest.set(label, stats);
        }
        stats.total += 1;
        const lastResult = test.results.at(-1);
        const status = lastResult?.status ?? test.status;
        if (status === "passed" || test.status === "expected") {
          stats.passed += 1;
        } else if (status === "skipped" || test.status === "skipped") {
          stats.skipped += 1;
        } else {
          sawFailure = true;
          stats.failed += 1;
          const firstError = lastResult?.errors?.[0] ?? lastResult?.error;
          const reason = normalizeFailureReason(firstError?.message ?? firstError?.stack, status);
          incrementCount(stats.reasons, reason);
        }
      }
    }
    for (const child of suite.suites ?? []) {
      visitSuite(child, ancestry);
    }
  }

  for (const root of report.suites) {
    visitSuite(root, []);
  }

  return sawFailure;
}

function sortedReasons(reasons: ReadonlyMap<string, number>): [string, number][] {
  return [...reasons.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function formatSummary(
  repeat: number,
  statsByTest: ReadonlyMap<string, TestStats>,
  runErrors: ReadonlyMap<string, number>,
): string {
  const lines = ["", `e2e:flaky summary (${repeat} runs):`];
  if (statsByTest.size === 0 && runErrors.size === 0) {
    lines.push("- No tests were recorded.");
  }
  for (const [label, stats] of statsByTest) {
    const details: string[] = [];
    if (stats.failed > 0) details.push(`${stats.failed} failed`);
    if (stats.skipped > 0) details.push(`${stats.skipped} skipped`);
    const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
    lines.push(`- ${label}: ${stats.passed}/${stats.total} passed${suffix}`);
    for (const [reason, count] of sortedReasons(stats.reasons)) {
      lines.push(`  - ${reason} (${count}x)`);
    }
  }
  if (runErrors.size > 0) {
    lines.push("- Run errors:");
    for (const [reason, count] of sortedReasons(runErrors)) {
      lines.push(`  - ${reason} (${count}x)`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function main(argv: readonly string[]): number {
  let parsed: ParsedArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    return 2;
  }

  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const reportDir = mkdtempSync(join(tmpdir(), "sigo-e2e-flaky-"));
  const statsByTest = new Map<string, TestStats>();
  const runErrors = new Map<string, number>();
  let anyFailed = false;

  try {
    for (let run = 1; run <= parsed.repeat; run += 1) {
      process.stdout.write(`\n=== e2e:flaky run ${run}/${parsed.repeat} ===\n`);
      const reportPath = join(reportDir, `run-${run}.json`);
      const playwrightArgs = [
        "exec",
        "playwright",
        "test",
        ...(parsed.hasConfig ? [] : ["--config", DEFAULT_CONFIG]),
        ...(parsed.hasRetries ? [] : ["--retries=0"]),
        "--add-reporter",
        "json",
        ...parsed.passthrough,
      ];
      const runEnv: NodeJS.ProcessEnv = {
        ...process.env,
        PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
      };
      delete runEnv.SIGO_CHECK_PLAYWRIGHT_REPORT;
      const result = spawnSync("pnpm", playwrightArgs, {
        cwd: process.cwd(),
        env: runEnv,
        stdio: "inherit",
      });

      if (result.error) {
        anyFailed = true;
        incrementCount(runErrors, `Failed to start Playwright: ${result.error.message}`);
        continue;
      }

      if (result.status !== 0) {
        anyFailed = true;
      }

      if (!existsSync(reportPath)) {
        if (result.status !== 0) {
          incrementCount(
            runErrors,
            `Playwright exited with code ${result.status ?? "unknown"} without writing a JSON report`,
          );
        }
        continue;
      }

      let rawJson: unknown;
      try {
        rawJson = JSON.parse(readFileSync(reportPath, "utf8"));
      } catch (error) {
        anyFailed = true;
        const message = error instanceof Error ? error.message : String(error);
        incrementCount(runErrors, `Playwright wrote invalid JSON report: ${message}`);
        continue;
      }
      const parsedReport = playwrightReportSchema.safeParse(rawJson);
      if (!parsedReport.success) {
        anyFailed = true;
        incrementCount(runErrors, "Playwright JSON report did not match expected schema");
        continue;
      }
      if (recordReport(parsedReport.data, statsByTest, runErrors)) {
        anyFailed = true;
      }
    }
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }

  process.stdout.write(formatSummary(parsed.repeat, statsByTest, runErrors));
  return anyFailed ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
