// CI scope (ADR-0041): which changes may skip the required test jobs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { isDocsOnly } from "./ci-diff.mjs";
import { planCi, plannedSigoBinPlatforms } from "./ci-scope.mjs";

const requiredJobs = [
  "static",
  "types",
  "rust-lint",
  "rust-test",
  "test",
  "test-discovery",
  "test-web",
  "test-integration",
  "test-server",
  "sigo-bin",
  "cli-binary",
  "mobile-bundle",
];
const planner = fileURLToPath(new URL("./ci-scope.mjs", import.meta.url));

test("uses the existing push base even without a fetchable origin", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "sigo-ci-scope-"));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=CI",
        "-c",
        "user.email=ci@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  try {
    git("init", "--quiet");
    git("commit", "--quiet", "--allow-empty", "-m", "base");
    const before = git("rev-parse", "HEAD");
    writeFileSync(path.join(cwd, "README.md"), "docs");
    git("add", "README.md");
    git("commit", "--quiet", "-m", "docs");
    const output = execFileSync(process.execPath, [planner], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, EVENT: "push", BEFORE: before, PR_LABELS: "null", GITHUB_OUTPUT: "" },
    });
    assert.equal(
      output,
      'jobs=["static"]\nforce=false\ndocs-only=true\ntest-web-shards=[1]\ntest-server-shards=[1,2,3]\nrust-test-shards=[1,2,3,4]\ne2e-shards=[1,2,3,4,5]\ne2e-real-core-shards=[1,2,3,4,5,6,7]\nmobile-bundle-shards=["ios","android"]\nsigo-bin-platforms=[]\n',
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test.each([
  ["an unlabeled PR", "pull_request"],
  ["a push to main", "push"],
])("plans the required tier for %s", (_, event) => {
  assert.deepEqual(planCi({ event, labels: [], files: ["package.json"] }), {
    jobs: requiredJobs,
    force: false,
    docsOnly: false,
  });
});

test.each(["pull_request", "push"])("plans only the docs check for a docs-only %s", (event) => {
  assert.deepEqual(planCi({ event, labels: [], files: ["README.md"] }), {
    jobs: ["static"],
    force: false,
    docsOnly: true,
  });
});

test.each([
  ["a labeled PR", "pull_request", ["enhancement", "ci:full"], ["package.json"], false],
  ["a labeled docs-only PR", "pull_request", ["ci:full"], ["README.md"], true],
  ["a labeled PR without a diff", "pull_request", ["ci:full"], null, false],
  ["a nightly run", "schedule", [], null, false],
  ["a manual dispatch", "workflow_dispatch", [], null, false],
])("plans the full tier for %s", (_, event, labels, files, docsOnly) => {
  assert.deepEqual(planCi({ event, labels, files }), {
    jobs: [
      ...requiredJobs,
      "macos",
      "test-browser",
      "gallery-linux",
      "e2e",
      "e2e-real-core",
      "desktop",
      ...(event === "schedule" ? ["clean-build"] : []),
    ],
    force: true,
    docsOnly,
  });
});

test.each([
  ["an unlabeled PR", "pull_request", []],
  ["a push to main", "push", []],
])("falls back to the required tier when the diff is unavailable for %s", (_, event, labels) => {
  assert.deepEqual(planCi({ event, labels, files: null }), {
    jobs: requiredJobs,
    force: false,
    docsOnly: false,
  });
});

test("Markdown docs, ADRs, root guides, and skill instructions are documentation only", () => {
  assert.equal(
    isDocsOnly([
      "docs/adr/0041-ci-tiers-and-trunk-promotion.md",
      "docs/agents/acceptance.md",
      "README.md",
      "AGENTS.md",
      ".agents/skills/commit/SKILL.md",
    ]),
    true,
  );
});

test("design boards, generated token docs, and component specs feed pnpm check, so they are code", () => {
  assert.equal(isDocsOnly(["docs/design/Card.dc.html"]), false);
  assert.equal(isDocsOnly(["docs/design/README.md"]), false);
  assert.equal(isDocsOnly(["docs/design-system/tokens.md"]), false);
  assert.equal(isDocsOnly(["docs/design-system/tokens.dtcg.json"]), false);
  assert.equal(isDocsOnly(["apps/web/src/ui/card.spec.md"]), false);
});

test("scripts and data under documentation folders are code", () => {
  assert.equal(isDocsOnly([".agents/skills/commit/scan-staged.sh"]), false);
  assert.equal(isDocsOnly([".agents/skills/design-review/side-by-side.test.mjs"]), false);
  assert.equal(isDocsOnly(["docs/prototypes/dual-viewer.py"]), false);
});

test("any code file makes the change code", () => {
  assert.equal(isDocsOnly(["docs/adr/0041-ci-tiers-and-trunk-promotion.md", "turbo.json"]), false);
  assert.equal(isDocsOnly([".github/workflows/ci.yml"]), false);
});

test("an unknown diff is never treated as documentation only", () => {
  assert.equal(isDocsOnly([]), false);
});

test("derives sigo-bin target platforms strictly from selected binary consumers", () => {
  assert.deepEqual(plannedSigoBinPlatforms(["static"]), []);
  assert.deepEqual(plannedSigoBinPlatforms(["static", "types", "rust-test", "test-web"]), []);
  assert.deepEqual(plannedSigoBinPlatforms(["static", "e2e"]), ["ubuntu-24.04"]);
  assert.deepEqual(plannedSigoBinPlatforms(["static", "desktop"]), ["macos-15"]);
  assert.deepEqual(plannedSigoBinPlatforms(["static", "e2e-real-core"]), ["macos-15"]);
  assert.deepEqual(plannedSigoBinPlatforms(["static", "cli-binary"]), ["ubuntu-24.04"]);
  assert.deepEqual(plannedSigoBinPlatforms(["static", "e2e", "e2e-real-core", "desktop"]), [
    "ubuntu-24.04",
    "macos-15",
  ]);
  assert.deepEqual(
    plannedSigoBinPlatforms(["static", "cli-binary", "e2e", "e2e-real-core", "desktop"]),
    ["ubuntu-24.04", "macos-15"],
  );
});
