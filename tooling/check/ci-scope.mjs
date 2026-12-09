// CI plan (ADR-0041), written to the outputs of the `plan` job in .github/workflows/ci.yml.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { plannedShardIds } from "./ci-shard-plan.mjs";

// Only Markdown counts as documentation, and only outside the folders pnpm check reads: design boards (docs/design)
// feed design:check, docs/design-system holds generated token outputs, and component *.spec.md files live under apps.
// Documentation-only changes still run the Markdown link and tracker checks (tooling/tests/docs.test.mjs).
const DOCS = /^(?:docs\/(?!design\/|design-system\/).*|\.agents\/.*|[^/]*)\.md$/;

/** True only when there is at least one changed file and every one of them is documentation. */
export function isDocsOnly(files) {
  return files.length > 0 && files.every((file) => DOCS.test(file));
}

export function planCi({ event, labels, files }) {
  const docsOnly = files !== null && isDocsOnly(files);
  const fullTier =
    event === "schedule" ||
    event === "workflow_dispatch" ||
    (event === "pull_request" && files !== null && labels.includes("ci:full"));
  const jobs = ["static"];
  if (fullTier || !docsOnly)
    jobs.push(
      "types",
      "rust",
      "test",
      "test-discovery",
      "test-web",
      "test-integration",
      "test-browser",
      "mobile-bundle",
      "gallery-linux",
    );
  if (fullTier) jobs.push("e2e", "renderer-gpu", "e2e-real-core", "desktop");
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

/** The tested PR merge commit's first parent is its target base. */
export function ciBaseRef(event, before, candidate = "HEAD") {
  if (event === "pull_request") return `${candidate}^1`;
  if (event === "push" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(before) && !/^0+$/.test(before)) {
    return before;
  }
  return null;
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
  const { EVENT = "", BEFORE = "", PR_LABELS = "null", GITHUB_OUTPUT } = process.env;
  const labels = JSON.parse(PR_LABELS) ?? [];
  if (!Array.isArray(labels) || !labels.every((label) => typeof label === "string")) {
    throw new Error("PR_LABELS must be a JSON array of strings or null");
  }
  const files = changedFiles(EVENT, BEFORE);
  const { jobs, force, docsOnly } = planCi({ event: EVENT, labels, files });
  const shards = plannedShardIds(process.env.CI_WEB_SHARDS ?? "1");
  const matrix = Object.entries(shards).map(
    ([name, ids]) => `${name}-shards=${JSON.stringify(ids)}\n`,
  );
  const outputs = `jobs=${JSON.stringify(jobs)}\nforce=${force}\ndocs-only=${docsOnly}\n${matrix.join("")}`;
  process.stdout.write(outputs);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, outputs);
}
