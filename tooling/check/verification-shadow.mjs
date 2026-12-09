import { appendFileSync } from "node:fs";
import process from "node:process";

import { ciBaseRef, planCi } from "./ci-scope.mjs";
import { git } from "./git.mjs";
import { planVerification } from "./verification-plan.mjs";

const OUTCOMES = new Set(["success", "failure", "skipped", "cancelled"]);

function executed({ result }) {
  return result === "success" || result === "failure";
}

function compare(plan, results) {
  const { jobs: matrix } = planCi({ event: "schedule", labels: [], files: null });
  const jobs = Object.fromEntries(
    matrix.map((job) => {
      const result = results[job]?.result;
      return [
        job,
        { selected: plan.jobs.includes(job), result: OUTCOMES.has(result) ? result : "missing" },
      ];
    }),
  );
  const matching = (predicate) => matrix.filter((job) => predicate(jobs[job]));
  return {
    fullMatrix: Object.values(jobs).every(executed),
    selectedFailures: matching((entry) => entry.selected && entry.result === "failure"),
    unselectedFailures: matching((entry) => !entry.selected && entry.result === "failure"),
    selectedWithoutResult: matching((entry) => entry.selected && !executed(entry)),
    jobs,
  };
}

function summary({ plan, comparison }) {
  return [
    "## Verification plan (shadow)",
    "",
    `Compared \`${plan.base ?? "unavailable"}\` with \`${plan.candidate}\`.`,
    plan.fallbackReasons.length > 0
      ? "The planner expanded to the full matrix. See the verification-shadow artifact for the reasons."
      : "The verification-shadow artifact includes the changed inputs and prerequisites.",
    comparison.fullMatrix ? "The full matrix ran." : "Some jobs have no observed result.",
    "",
    "| Job | Selected | Observed |",
    "| --- | --- | --- |",
    ...Object.entries(comparison.jobs).map(
      ([job, { selected, result }]) => `| ${job} | ${selected ? "yes" : "no"} | ${result} |`,
    ),
    "",
    `Unselected failures to investigate: ${comparison.unselectedFailures.join(", ") || "none"}`,
    "",
  ].join("\n");
}

function main() {
  const {
    EVENT = "",
    BEFORE = "",
    CANDIDATE = "HEAD",
    CI_RESULTS = "{}",
    GITHUB_STEP_SUMMARY,
  } = process.env;
  const cwd = process.cwd();
  // Nightly and manual runs exercise the full matrix. Compare their candidate's first-parent
  // change with that matrix, like a single-commit push, to surface failures outside the plan.
  const base =
    EVENT === "schedule" || EVENT === "workflow_dispatch"
      ? `${CANDIDATE}^1`
      : ciBaseRef(EVENT, BEFORE, CANDIDATE);
  let plan = planVerification({ cwd, base, candidate: CANDIDATE });
  if (EVENT === "push" && base && plan.base === null) {
    try {
      git(cwd, ["fetch", "--no-tags", "--depth=1", "origin", base]);
    } catch {
      // Keep the full fallback when Git cannot fetch the original push baseline.
    }
    plan = planVerification({ cwd, base, candidate: CANDIDATE });
  }
  const results = JSON.parse(CI_RESULTS);
  if (!results || typeof results !== "object" || Array.isArray(results)) {
    throw new Error("CI_RESULTS must be an object keyed by job");
  }
  const report = { plan, comparison: compare(plan, results) };
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary(report));
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`verification-shadow: unable to produce a valid report: ${error.message}\n`);
  process.exitCode = 1;
}
