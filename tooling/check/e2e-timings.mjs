// Refreshes `tooling/check/e2e-timings.json`, the per-spec-file seconds that `e2e-shard-balance.mjs`
// uses to balance Playwright CI shards. Specs without an entry fall back to the suite `defaultSeconds`.
//
// Usage:
//   PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/e2e.json pnpm test:e2e --reporter=line,json
//   pnpm e2e:timings --suite e2e [--source "<label>"] /tmp/e2e.json [more-report.json ...]
//   pnpm e2e:timings --prune
//
// Measured spec files take the average of their per-report totals (sharded reports of one run each hold
// distinct files). Live specs that the reports did not measure keep their previous value. Every run drops
// entries whose spec file no longer exists; `tooling/check/e2e-timings.test.mjs` enforces that.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { DEFAULT_E2E_TIMINGS_PATH, normalizeSpecPath } from "./e2e-shard-balance.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SPEC_DIR = "tooling/tests/";
const USAGE =
  "Usage: pnpm e2e:timings --suite <name> [--source <label>] <playwright-report.json>...\n" +
  "       pnpm e2e:timings --prune\n";

function repoSpecPath(file) {
  const normalized = normalizeSpecPath(file);
  return normalized.startsWith(SPEC_DIR) ? normalized : `${SPEC_DIR}${normalized}`;
}

function finalAttemptMs(test) {
  const results = Array.isArray(test?.results) ? test.results : [];
  const duration = results.at(-1)?.duration;
  return typeof duration === "number" && Number.isFinite(duration) && duration >= 0 ? duration : 0;
}

function suiteMs(suite) {
  let total = 0;
  for (const spec of suite?.specs ?? []) {
    for (const test of spec?.tests ?? []) total += finalAttemptMs(test);
  }
  for (const child of suite?.suites ?? []) total += suiteMs(child);
  return total;
}

/** Sums the final-attempt duration of every test per spec file in one Playwright JSON report. */
export function specSecondsFromReport(report) {
  if (!Array.isArray(report?.suites)) throw new Error("Playwright report is missing suites");
  const totals = new Map();
  for (const suite of report.suites) {
    if (typeof suite?.file !== "string" || suite.file.length === 0) {
      throw new Error("Playwright report has a top-level suite without a spec file");
    }
    const file = repoSpecPath(suite.file);
    totals.set(file, (totals.get(file) ?? 0) + suiteMs(suite));
  }
  return new Map([...totals].map(([file, ms]) => [file, ms / 1000]));
}

const round = (seconds) => Math.round(seconds * 100) / 100;

function sortedFiles(files) {
  return Object.fromEntries(Object.entries(files).toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

/** Drops timing entries whose spec file does not exist, in every suite. */
export function pruneTimings(document, exists) {
  const suites = {};
  for (const [name, suite] of Object.entries(document.suites)) {
    const files = Object.fromEntries(Object.entries(suite.files).filter(([file]) => exists(file)));
    suites[name] = { ...suite, files: sortedFiles(files) };
  }
  return { ...document, suites };
}

/** Merges measured seconds from Playwright reports into one suite, then prunes deleted specs. */
export function updateTimings(document, { suite, reports, exists, source }) {
  const measured = new Map();
  for (const report of reports) {
    for (const [file, seconds] of specSecondsFromReport(report)) {
      measured.set(file, [...(measured.get(file) ?? []), seconds]);
    }
  }
  const previous = document.suites[suite] ?? { defaultSeconds: 8, files: {} };
  const files = { ...previous.files };
  for (const [file, samples] of measured) {
    files[file] = round(samples.reduce((sum, value) => sum + value, 0) / samples.length);
  }
  return pruneTimings(
    {
      ...document,
      ...(source ? { source } : {}),
      suites: { ...document.suites, [suite]: { ...previous, files } },
    },
    exists,
  );
}

function parseArgs(argv) {
  const options = { prune: false, suite: undefined, source: undefined, reports: [] };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--") continue;
    if (arg === "--prune") options.prune = true;
    else if (arg === "--suite" || arg === "--source") {
      const value = argv[++index];
      if (!value) return { error: `${arg} needs a value` };
      options[arg.slice(2)] = value;
    } else if (arg.startsWith("--")) return { error: `Unknown argument: ${arg}` };
    else options.reports.push(arg);
  }
  if (options.prune ? options.suite || options.reports.length > 0 : !options.suite) {
    return { error: "Pass either --prune or --suite with at least one report" };
  }
  if (!options.prune && options.reports.length === 0) return { error: "Missing report path" };
  return options;
}

const exists = (file) => existsSync(path.join(REPO_ROOT, file));

function runCli(argv) {
  const options = parseArgs(argv);
  if (options.error) {
    process.stderr.write(`${options.error}\n${USAGE}`);
    return 2;
  }
  const document = JSON.parse(readFileSync(DEFAULT_E2E_TIMINGS_PATH, "utf8"));
  const next = options.prune
    ? pruneTimings(document, exists)
    : updateTimings(document, {
        suite: options.suite,
        reports: options.reports.map((file) => JSON.parse(readFileSync(file, "utf8"))),
        exists,
        source: options.source,
      });
  writeFileSync(DEFAULT_E2E_TIMINGS_PATH, `${JSON.stringify(next, null, 2)}\n`);
  for (const [name, suite] of Object.entries(next.suites)) {
    process.stdout.write(`${name}: ${Object.keys(suite.files).length} spec timings\n`);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = runCli(process.argv.slice(2));
}
