// CI execution plan (ADR-0047), written to the outputs of the `plan` job in .github/workflows/ci.yml.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { ciBaseRef, isDocsOnly } from "./ci-diff.mjs";
import { plannedMatrices } from "./ci-shard-plan.mjs";
import { planRunVerification } from "./verification-plan.mjs";

const SIGO_BIN_LINUX_JOBS = ["cli-binary", "e2e", "desktop"];
const SIGO_BIN_MACOS_JOBS = ["cli-binary", "e2e-real-core"];

export function plannedSigoBinPlatforms(jobs) {
  const platforms = [];
  if (SIGO_BIN_LINUX_JOBS.some((job) => jobs.includes(job))) platforms.push("ubuntu-24.04");
  if (SIGO_BIN_MACOS_JOBS.some((job) => jobs.includes(job))) platforms.push("macos-15");
  return platforms;
}

function requiresFullCi(event, labels) {
  return (
    event === "schedule" ||
    event === "workflow_dispatch" ||
    (event === "pull_request" && labels.includes("ci:full"))
  );
}

export function planCi({ event, labels, files }) {
  const docsOnly = files !== null && isDocsOnly(files);
  const fullTier = requiresFullCi(event, labels);
  const jobs = ["static"];
  if (fullTier || !docsOnly)
    jobs.push(
      "types",
      "rust",
      "test",
      "test-discovery",
      "test-web",
      "test-integration",
      "sigo-bin",
      "cli-binary",
      "mobile-bundle",
    );
  if (fullTier)
    jobs.push("test-browser", "gallery-linux", "e2e", "renderer-gpu", "e2e-real-core", "desktop");
  if (event === "schedule") jobs.push("clean-build");
  return { jobs, force: fullTier, docsOnly };
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function diffFiles(base) {
  return git("diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--")
    .split("\0")
    .filter(Boolean);
}

/** Files changed by this run's event, or null when the diff cannot be known. */
function changedFiles(event, before) {
  const base = ciBaseRef(event, before);
  if (base === null) return null;
  try {
    try {
      return diffFiles(base);
    } catch (error) {
      if (event !== "push") throw error;
      git("fetch", "--no-tags", "--depth=1", "origin", base);
      return diffFiles(base);
    }
  } catch (error) {
    process.stderr.write(
      `ci-scope: diff unavailable (${String(error)}); running the full required tier\n`,
    );
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {
    EVENT = "",
    BEFORE = "",
    PR_LABELS = "null",
    CI_PLAN_MODE = "",
    GITHUB_OUTPUT,
    GITHUB_STEP_SUMMARY,
  } = process.env;
  const labels = JSON.parse(PR_LABELS) ?? [];
  if (!Array.isArray(labels) || !labels.every((label) => typeof label === "string")) {
    throw new Error("PR_LABELS must be a JSON array of strings or null");
  }
  const incremental =
    CI_PLAN_MODE === "incremental" &&
    ["pull_request", "push"].includes(EVENT) &&
    !requiresFullCi(EVENT, labels);
  const plan = incremental
    ? planRunVerification({ event: EVENT, before: BEFORE })
    : planCi({ event: EVENT, labels, files: changedFiles(EVENT, BEFORE) });
  if (incremental) {
    console.log(JSON.stringify(plan, null, 2));
    if (GITHUB_STEP_SUMMARY) {
      const reasons = plan.fallbackReasons.map((reason) => `\n- ${reason}`).join("");
      appendFileSync(
        GITHUB_STEP_SUMMARY,
        `## Incremental verification\n\nSelected jobs: ${plan.jobs.join(", ")}${reasons}\n`,
      );
    }
  }
  const { jobs, force = false, docsOnly } = plan;
  const shards = plannedMatrices(process.env.CI_WEB_SHARDS ?? "1");
  const sigoBinPlatforms = plannedSigoBinPlatforms(jobs);
  const matrix = Object.entries(shards).map(
    ([name, ids]) => `${name}-shards=${JSON.stringify(ids)}\n`,
  );
  const outputs = `jobs=${JSON.stringify(jobs)}\nforce=${force}\ndocs-only=${docsOnly}\n${matrix.join("")}sigo-bin-platforms=${JSON.stringify(sigoBinPlatforms)}\n`;
  process.stdout.write(outputs);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, outputs);
}
