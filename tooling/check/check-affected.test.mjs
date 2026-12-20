// Public CLI tests for `pnpm check:affected` in temporary git repositories (SIGO-562).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, test, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CHECK_AFFECTED_CLI = join(REPO_ROOT, "tooling/check/check-affected.mjs");

const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function writeFiles(root, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(root, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content);
  }
}

function nonEmptyLines(text) {
  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

function recordScript(pkgName, taskName) {
  const code = `const fs = require("node:fs"); if (process.env.SIGO_RECORD_FILE) fs.appendFileSync(process.env.SIGO_RECORD_FILE, ${JSON.stringify(`${pkgName}:${taskName}\n`)});`;
  return `node -e ${JSON.stringify(code)}`;
}

function createWorkspaceRepo() {
  const dir = mkdtempSync(join(tmpdir(), "sigo-affected-"));
  tempDirs.push(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Sigo Test"]);
  git(dir, ["config", "commit.gpgsign", "false"]);

  writeFiles(dir, {
    ".gitignore": ".scratch/\n",
    ".oxfmtrc.json": JSON.stringify({ ignorePatterns: ["docs/design/*.dc.html"] }),
    ".oxlintrc.json": JSON.stringify({ categories: { correctness: "error" } }),
    "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - contexts/*\n",
    "package.json": JSON.stringify(
      {
        name: "tmp-monorepo",
        type: "module",
        private: true,
        scripts: {
          "design:check":
            "node -e \"const fs = require('node:fs'); if (process.env.SIGO_RECORD_FILE) fs.appendFileSync(process.env.SIGO_RECORD_FILE, 'design:check:' + process.argv.slice(1).join(',') + '\\n');\"",
        },
      },
      null,
      2,
    ),
    "contexts/alpha/package.json": JSON.stringify(
      {
        name: "@sigo/alpha",
        type: "module",
        scripts: {
          "types:check": recordScript("@sigo/alpha", "types:check"),
          test: recordScript("@sigo/alpha", "test"),
        },
      },
      null,
      2,
    ),
    "contexts/alpha/src/index.ts": "export const alpha = 1;\n",
    "contexts/beta/package.json": JSON.stringify(
      {
        name: "@sigo/beta",
        type: "module",
        scripts: {
          "types:check": recordScript("@sigo/beta", "types:check"),
          test: recordScript("@sigo/beta", "test"),
        },
      },
      null,
      2,
    ),
    "contexts/beta/src/index.ts": "export const beta = 2;\n",
    "apps/web/package.json": JSON.stringify(
      {
        name: "@sigo/web",
        type: "module",
        dependencies: { "@sigo/alpha": "workspace:*" },
        scripts: {
          "types:check": recordScript("@sigo/web", "types:check"),
          test: recordScript("@sigo/web", "test"),
        },
      },
      null,
      2,
    ),
    "apps/web/src/index.ts": "export const web = 3;\n",
    "apps/desktop/package.json": JSON.stringify(
      {
        name: "@sigo/desktop",
        type: "module",
        dependencies: { "@sigo/web": "workspace:*" },
        scripts: {
          "types:check": recordScript("@sigo/desktop", "types:check"),
          test: recordScript("@sigo/desktop", "test"),
        },
      },
      null,
      2,
    ),
    "apps/desktop/src/index.ts": "export const desktop = 4;\n",
    "apps/mobile/package.json": JSON.stringify(
      {
        name: "@sigo/mobile",
        type: "module",
        dependencies: { "@sigo/beta": "workspace:*" },
        scripts: {
          "types:check": recordScript("@sigo/mobile", "types:check"),
          test: recordScript("@sigo/mobile", "test"),
        },
      },
      null,
      2,
    ),
    "apps/mobile/src/index.ts": "export const mobile = 5;\n",
    "docs/design/DeskThing.dc.html": "<!doctype html><x-dc><div>Desk</div></x-dc>\n",
    "docs/design/IOSPlain.dc.html": "<!doctype html><x-dc><div>IOS</div></x-dc>\n",
  });

  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "initial monorepo"]);
  return dir;
}

test("check:affected selects only the modified context and its transitive dependents", () => {
  const repo = createWorkspaceRepo();
  git(repo, ["checkout", "-q", "-b", "feat/alpha-change"]);
  writeFiles(repo, {
    "contexts/alpha/src/index.ts": "export const alpha = 10;\n",
  });
  git(repo, ["add", "contexts/alpha/src/index.ts"]);
  git(repo, ["commit", "-q", "-m", "update alpha"]);

  const recordFile = join(repo, ".scratch/ran.log");
  mkdirSync(dirname(recordFile), { recursive: true });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, SIGO_RECORD_FILE: recordFile },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = nonEmptyLines(result.stdout);
  assert.equal(lines.length, 1, `Expected 1 summary line, got:\n${result.stdout}`);
  assert.match(lines[0], /^check:affected:\s+ok\b/);

  const ran = nonEmptyLines(readFileSync(recordFile, "utf8")).sort();
  assert.deepEqual(ran, [
    "@sigo/alpha:test",
    "@sigo/alpha:types:check",
    "@sigo/desktop:test",
    "@sigo/desktop:types:check",
    "@sigo/web:test",
    "@sigo/web:types:check",
  ]);
});

test("check:affected combines merge-base changes with staged, unstaged, and untracked changes", () => {
  const repo = createWorkspaceRepo();
  git(repo, ["checkout", "-q", "-b", "feat/mixed"]);
  // Untracked file in contexts/beta should pull in @sigo/beta and @sigo/mobile.
  writeFiles(repo, {
    "contexts/beta/src/extra.ts": "export const extra = 99;\n",
  });

  const recordFile = join(repo, ".scratch/ran.log");
  mkdirSync(dirname(recordFile), { recursive: true });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, SIGO_RECORD_FILE: recordFile },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const ran = nonEmptyLines(readFileSync(recordFile, "utf8")).sort();
  assert.deepEqual(ran, [
    "@sigo/beta:test",
    "@sigo/beta:types:check",
    "@sigo/mobile:test",
    "@sigo/mobile:types:check",
  ]);
});

test("check:affected triggers scoped design:check when a design board changes", () => {
  const repo = createWorkspaceRepo();
  git(repo, ["checkout", "-q", "-b", "feat/design-board"]);
  writeFiles(repo, {
    "docs/design/DeskThing.dc.html":
      '<!doctype html><x-dc><div>Updated Desk</div><dc-import name="IOSPlain"></dc-import></x-dc>\n',
  });
  git(repo, ["add", "docs/design/DeskThing.dc.html"]);
  git(repo, ["commit", "-q", "-m", "update DeskThing board"]);

  const recordFile = join(repo, ".scratch/ran.log");
  mkdirSync(dirname(recordFile), { recursive: true });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, SIGO_RECORD_FILE: recordFile },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = nonEmptyLines(result.stdout);
  assert.equal(lines.length, 1, `Expected 1 summary line, got:\n${result.stdout}`);
  assert.match(lines[0], /^check:affected:\s+ok\b/);
  assert.deepEqual(nonEmptyLines(readFileSync(recordFile, "utf8")), ["design:check:DeskThing"]);

  // Modifying an imported board should expand design:check to include its importer.
  writeFiles(repo, {
    "docs/design/IOSPlain.dc.html": "<!doctype html><x-dc><div>Updated IOS</div></x-dc>\n",
  });
  writeFileSync(recordFile, "");

  const expanded = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, SIGO_RECORD_FILE: recordFile },
  });
  assert.equal(expanded.status, 0, expanded.stderr);
  assert.deepEqual(nonEmptyLines(readFileSync(recordFile, "utf8")), [
    "design:check:DeskThing,IOSPlain",
  ]);
});

test("check:affected prints diagnostics, summary line, and existing log path on failure", () => {
  const repo = createWorkspaceRepo();
  git(repo, ["checkout", "-q", "-b", "feat/broken-alpha"]);
  writeFiles(repo, {
    "contexts/alpha/src/index.ts": "const unusedInAlpha = 1;\nexport const alpha = 2;\n",
  });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  const lines = nonEmptyLines(result.stderr);
  assert.ok(lines.length >= 3, `Expected diagnostics + summary + log, got:\n${result.stderr}`);
  assert.match(lines[0], /^contexts\/alpha\/src\/index\.ts:1\s+\S+\s+.+/);
  assert.match(lines.at(-2), /^check:affected:\s+failed\b/);
  const logMatch = /^Log:\s+(.+)$/m.exec(result.stderr);
  assert.ok(logMatch, `Missing log path in:\n${result.stderr}`);
  const logPath = logMatch[1].trim();
  assert.equal(existsSync(logPath), true, `Log path should exist: ${logPath}`);
  assert.match(readFileSync(logPath, "utf8"), /unusedInAlpha/);
});

test("check:affected reports design:check diagnostics when a board fails real design validation", () => {
  const repo = createWorkspaceRepo();
  // Remove stub design:check script so check:affected falls back to the real tooling/design CLI.
  writeFiles(repo, {
    "package.json": JSON.stringify(
      { name: "tmp-monorepo", type: "module", private: true },
      null,
      2,
    ),
  });
  git(repo, ["add", "package.json"]);
  git(repo, ["commit", "-q", "-m", "use real design check"]);

  git(repo, ["checkout", "-q", "-b", "feat/invalid-board"]);
  writeFiles(repo, {
    "docs/design/DeskThing.dc.html":
      "<!doctype html><x-dc><div>Changed without spec</div></x-dc>\n",
  });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  const lines = nonEmptyLines(result.stderr);
  assert.ok(lines.length >= 3, `Expected diagnostics + summary + log, got:\n${result.stderr}`);
  assert.match(lines[0], /design:/);
  assert.match(lines.at(-2), /^check:affected:\s+failed\b/);
  const logMatch = /^Log:\s+(.+)$/m.exec(result.stderr);
  assert.ok(logMatch, `Missing log path in:\n${result.stderr}`);
  assert.equal(existsSync(logMatch[1].trim()), true);
});

test("check:affected prints one summary line when there are no changed files", () => {
  const repo = createWorkspaceRepo();

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = nonEmptyLines(result.stdout);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^check:affected:\s+ok\b.*no changed files/);
});

test("check:affected treats top-level tooling/*.mjs lint rule edits as shared config affecting all packages and tooling", () => {
  const repo = createWorkspaceRepo();
  writeFiles(repo, {
    "package.json": JSON.stringify(
      {
        name: "tmp-monorepo",
        type: "module",
        private: true,
        scripts: {
          "test:tooling": "echo ok",
        },
      },
      null,
      2,
    ),
    "tooling/derive-from-schema-rule.mjs": "export const ruleVersion = 1;\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "add top-level lint rule"]);

  git(repo, ["checkout", "-q", "-b", "feat/lint-rule-change"]);
  writeFiles(repo, {
    "tooling/derive-from-schema-rule.mjs": "export const ruleVersion = 2;\n",
  });

  const dryRun = spawnSync(process.execPath, [CHECK_AFFECTED_CLI, "--dry-run", "--json"], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const plan = JSON.parse(dryRun.stdout);
  assert.equal(plan.allPackages, true);
  assert.equal(plan.rootTooling, true);
  assert.deepEqual(plan.packages, [
    "@sigo/alpha",
    "@sigo/beta",
    "@sigo/desktop",
    "@sigo/mobile",
    "@sigo/web",
  ]);

  // Verify repo-wide lint actually runs on untouched packages when a top-level lint rule changes.
  git(repo, ["checkout", "-q", "main"]);
  writeFiles(repo, {
    "contexts/alpha/src/index.ts": "const unusedInUntouchedPackage = 1;\nexport const alpha = 1;\n",
  });
  const oxfmtBin = join(
    REPO_ROOT,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "oxfmt.cmd" : "oxfmt",
  );
  execFileSync(oxfmtBin, [], { cwd: repo, stdio: "ignore" });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "format repo and add pre-existing lint issue on main"]);
  git(repo, ["checkout", "-q", "-b", "feat/lint-rule-triggers-repo-lint"]);
  writeFiles(repo, {
    "tooling/motion-rule.mjs": "export const ruleVersion = 2;\n",
  });

  const lintRun = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.notEqual(lintRun.status, 0);
  assert.match(lintRun.stderr, /^contexts\/alpha\/src\/index\.ts:1\s+\S+\s+.+/m);
});

function addManifestTarget(repo, notes = {}) {
  writeFiles(repo, {
    "docs/design/manifest.json": JSON.stringify(
      {
        entries: [
          {
            board: "DeskThing",
            state: {},
            platform: "web",
            target: { component: "apps/web/src/ui/desk-thing.tsx#DeskThing" },
            status: "implemented",
            ...notes,
          },
          {
            board: "DeskThing",
            state: {},
            platform: "desktop",
            target: { component: "apps/web/src/ui/desk-thing.tsx#DeskThing" },
            status: "implemented",
          },
        ],
      },
      null,
      2,
    ),
    "apps/web/src/ui/desk-thing.tsx": "export const DeskThing = 1;\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "register DeskThing implementation target"]);
}

test("check:affected hints when UI code in a manifest target changes without its design board", () => {
  const repo = createWorkspaceRepo();
  addManifestTarget(repo);
  git(repo, ["checkout", "-q", "-b", "feat/code-only"]);
  writeFiles(repo, { "apps/web/src/ui/desk-thing.tsx": "export const DeskThing = 2;\n" });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  const lines = nonEmptyLines(result.stdout);
  assert.equal(lines.length, 2, `Expected hint + summary line, got:\n${result.stdout}`);
  assert.match(
    lines[0],
    /^apps\/web\/src\/ui\/desk-thing\.tsx:1\s+design\/board-lead\s+.*docs\/design\/DeskThing\.dc\.html/,
  );
  assert.match(lines[1], /^check:affected:\s+ok\b/);
});

test("check:affected does not hint when the design board changes with its UI code", () => {
  const repo = createWorkspaceRepo();
  addManifestTarget(repo);
  git(repo, ["checkout", "-q", "-b", "feat/board-first"]);
  writeFiles(repo, {
    "apps/web/src/ui/desk-thing.tsx": "export const DeskThing = 2;\n",
    "docs/design/DeskThing.dc.html": "<!doctype html><x-dc><div>Desk v2</div></x-dc>\n",
  });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  const lines = nonEmptyLines(result.stdout);
  assert.equal(lines.length, 1, `Expected only the summary line, got:\n${result.stdout}`);
  assert.match(lines[0], /^check:affected:\s+ok\b/);
  assert.doesNotMatch(result.stdout + result.stderr, /design\/board-lead/);
});

test("check:affected does not hint for UI code whose manifest record registers an explicit exception", () => {
  const repo = createWorkspaceRepo();
  addManifestTarget(repo, {
    exceptions: [{ state: {}, what: "No hover glow", reason: "Glow token not shipped yet" }],
  });
  git(repo, ["checkout", "-q", "-b", "feat/code-with-exception"]);
  writeFiles(repo, { "apps/web/src/ui/desk-thing.tsx": "export const DeskThing = 2;\n" });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /design\/board-lead/);
});

test("check:affected still hints for UI code whose record only carries legacy deviations", () => {
  const repo = createWorkspaceRepo();
  addManifestTarget(repo, {
    legacyDeviations: [{ what: "No hover glow", reason: "Migrated hand note", ticket: "SIGO-1" }],
  });
  git(repo, ["checkout", "-q", "-b", "feat/code-with-legacy-note"]);
  writeFiles(repo, { "apps/web/src/ui/desk-thing.tsx": "export const DeskThing = 2;\n" });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /^apps\/web\/src\/ui\/desk-thing\.tsx:1\s+design\/board-lead\s+.*docs\/design\/DeskThing\.dc\.html/m,
  );
});

test("check:affected keeps the failing exit code and lists board-lead hints with failure diagnostics", () => {
  const repo = createWorkspaceRepo();
  addManifestTarget(repo);
  git(repo, ["checkout", "-q", "-b", "feat/code-only-broken"]);
  writeFiles(repo, {
    "apps/web/src/ui/desk-thing.tsx": "const unusedInDesk = 1;\nexport const DeskThing = 2;\n",
  });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(
    result.stderr,
    /^apps\/web\/src\/ui\/desk-thing\.tsx:1\s+design\/board-lead\s+.*docs\/design\/DeskThing\.dc\.html/m,
  );
  assert.match(result.stderr, /unusedInDesk|no-unused-vars/);
  assert.match(nonEmptyLines(result.stderr).at(-2), /^check:affected:\s+failed\b/);
});

// A `design:conformance` stand-in: records its arguments and prints the report JSON from
// SIGO_CONFORMANCE_REPORT, or fails like an unusable environment when SIGO_CONFORMANCE_FAIL is set.
const FAKE_CONFORMANCE = `const fs = require("node:fs");
if (process.env.SIGO_RECORD_FILE) fs.appendFileSync(process.env.SIGO_RECORD_FILE, "design:conformance:" + process.argv.slice(2).join(",") + "\\n");
if (process.env.SIGO_CONFORMANCE_FAIL) { console.error(process.env.SIGO_CONFORMANCE_FAIL); process.exit(1); }
process.stdout.write(fs.readFileSync(process.env.SIGO_CONFORMANCE_REPORT, "utf8"));
`;

function addConformanceTarget(repo) {
  const manifest = {
    entries: [
      {
        board: "DeskThing",
        state: {},
        platform: "web",
        target: { component: "apps/web/src/ui/desk-thing.tsx#DeskThing" },
        fixture: "gallery:desk-thing",
        status: "implemented",
      },
    ],
  };
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  pkg.scripts["design:conformance"] = "node scripts/fake-conformance.cjs";
  writeFiles(repo, {
    "package.json": JSON.stringify(pkg, null, 2),
    "scripts/fake-conformance.cjs": FAKE_CONFORMANCE,
    "docs/design/manifest.json": JSON.stringify(manifest, null, 2),
    "apps/web/src/ui/desk-thing.tsx": "export const DeskThing = 1;\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "register DeskThing conformance target"]);
}

function conformanceResult(file, status, ratio) {
  const compared = status === "pass" || status === "over-threshold";
  return {
    board: "DeskThing",
    file,
    state: {},
    theme: "dark",
    fixture: "gallery:desk-thing",
    source: "gallery",
    platforms: ["web"],
    entries: [0],
    status,
    threshold: 0.02,
    diff: compared
      ? {
          ratio,
          pixels: Math.round(ratio * 10_000),
          total: 10_000,
          boardSize: { width: 100, height: 100 },
          implementationSize: { width: 100, height: 100 },
        }
      : null,
    images: compared
      ? {
          board: `.scratch/design-conformance/DeskThing/${file}.board.png`,
          implementation: `.scratch/design-conformance/DeskThing/${file}.implementation.png`,
          diff: `.scratch/design-conformance/DeskThing/${file}.diff.png`,
          sideBySide: `.scratch/design-conformance/DeskThing/${file}.side-by-side.png`,
        }
      : null,
    reason: compared ? null : "Chromium is not installed (pnpm exec playwright install chromium)",
  };
}

function writeConformanceReport(repo, results) {
  const count = (status) => results.filter((result) => result.status === status).length;
  const report = {
    version: 1,
    defaultThreshold: 0.02,
    tolerance: 24,
    out: ".scratch/design-conformance",
    summary: {
      total: results.length,
      pass: count("pass"),
      "over-threshold": count("over-threshold"),
      "missing-implementation": count("missing-implementation"),
      exception: count("exception"),
    },
    results,
  };
  const file = join(repo, ".scratch/conformance-report.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(report));
  return file;
}

function runAffected(repo, env = {}) {
  const recordFile = join(repo, ".scratch/ran.log");
  mkdirSync(dirname(recordFile), { recursive: true });
  writeFileSync(recordFile, "");
  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, SIGO_RECORD_FILE: recordFile, ...env },
  });
  return { ...result, ran: nonEmptyLines(readFileSync(recordFile, "utf8")) };
}

test("check:affected reports conformance for affected boards without changing the exit code", () => {
  const repo = createWorkspaceRepo();
  addConformanceTarget(repo);
  git(repo, ["checkout", "-q", "-b", "feat/board-change"]);
  writeFiles(repo, {
    "docs/design/DeskThing.dc.html": "<!doctype html><x-dc><div>Desk v2</div></x-dc>\n",
  });
  const report = writeConformanceReport(repo, [
    conformanceResult("desk-dark.png", "pass", 0.005),
    conformanceResult("desk-light.png", "over-threshold", 0.12),
  ]);

  const result = runAffected(repo, { SIGO_CONFORMANCE_REPORT: report });

  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.ran.includes("design:conformance:--json,DeskThing"), result.ran.join("\n"));
  const lines = nonEmptyLines(result.stdout);
  assert.match(
    result.stdout,
    /^docs\/design\/DeskThing\.dc\.html:1\s+design\/conformance\s+desk-dark\.png .*pass.*0\.50%.*DeskThing\/desk-dark\.png\.side-by-side\.png/m,
  );
  assert.match(
    result.stdout,
    /^docs\/design\/DeskThing\.dc\.html:1\s+design\/conformance\s+desk-light\.png .*over threshold.*12\.00%.*desk-light\.png\.side-by-side\.png/m,
  );
  assert.match(
    result.stdout,
    /1 pass, 1 over threshold.*\.scratch\/design-conformance\/report\.json/,
  );
  assert.match(lines.at(-1), /^check:affected:\s+ok\b/);
});

test("check:affected does not run conformance when no design board is affected", () => {
  const repo = createWorkspaceRepo();
  addConformanceTarget(repo);
  git(repo, ["checkout", "-q", "-b", "feat/beta-only"]);
  writeFiles(repo, { "contexts/beta/src/index.ts": "export const beta = 3;\n" });

  const result = runAffected(repo, { SIGO_CONFORMANCE_FAIL: "must not run" });

  assert.equal(result.status, 0, result.stderr);
  assert.ok(
    !result.ran.some((line) => line.startsWith("design:conformance")),
    result.ran.join("\n"),
  );
  assert.doesNotMatch(result.stdout + result.stderr, /design\/conformance/);
  assert.equal(nonEmptyLines(result.stdout).length, 1);
});

test("check:affected drops the board-lead hint when conformance of that board passes", () => {
  const repo = createWorkspaceRepo();
  addConformanceTarget(repo);
  git(repo, ["checkout", "-q", "-b", "feat/refactor-only"]);
  writeFiles(repo, { "apps/web/src/ui/desk-thing.tsx": "export const DeskThing = 2;\n" });

  // `default.fixed.png` is the render of the fixture board's only state.
  const passing = runAffected(repo, {
    SIGO_CONFORMANCE_REPORT: writeConformanceReport(repo, [
      conformanceResult("default.fixed.png", "pass", 0.001),
    ]),
  });
  assert.equal(passing.status, 0, passing.stderr);
  assert.ok(passing.ran.includes("design:conformance:--json,DeskThing"), passing.ran.join("\n"));
  assert.doesNotMatch(passing.stdout, /design\/board-lead/);
  assert.match(passing.stdout, /design\/conformance\s+default\.fixed\.png .*pass/);

  const drifting = runAffected(repo, {
    SIGO_CONFORMANCE_REPORT: writeConformanceReport(repo, [
      conformanceResult("default.fixed.png", "over-threshold", 0.2),
    ]),
  });
  assert.equal(drifting.status, 0, drifting.stderr);
  assert.match(
    drifting.stdout,
    /^apps\/web\/src\/ui\/desk-thing\.tsx:1\s+design\/board-lead\s+.*docs\/design\/DeskThing\.dc\.html/m,
  );
});

test("check:affected reports conformance as skipped when it cannot run, keeping the hint and exit code", () => {
  const repo = createWorkspaceRepo();
  addConformanceTarget(repo);
  git(repo, ["checkout", "-q", "-b", "feat/no-browser"]);
  writeFiles(repo, { "apps/web/src/ui/desk-thing.tsx": "export const DeskThing = 2;\n" });

  const failing = runAffected(repo, { SIGO_CONFORMANCE_FAIL: "No such boards: DeskThing" });
  assert.equal(failing.status, 0, failing.stderr);
  assert.match(
    failing.stdout,
    /^design\/conformance skipped for DeskThing: No such boards: DeskThing/m,
  );
  assert.match(failing.stdout, /design\/board-lead/);
  assert.match(nonEmptyLines(failing.stdout).at(-1), /^check:affected:\s+ok\b/);

  const noBrowser = runAffected(repo, {
    SIGO_CONFORMANCE_REPORT: writeConformanceReport(repo, [
      conformanceResult("desk-dark.png", "missing-implementation", 0),
      conformanceResult("desk-light.png", "missing-implementation", 0),
    ]),
  });
  assert.equal(noBrowser.status, 0, noBrowser.stderr);
  const skipped = nonEmptyLines(noBrowser.stdout).filter((line) =>
    line.includes("design/conformance"),
  );
  assert.deepEqual(skipped.length, 1, noBrowser.stdout);
  assert.match(
    skipped[0],
    /skipped for DeskThing: no state could be compared \(Chromium is not installed/,
  );
  assert.match(noBrowser.stdout, /design\/board-lead/);
});

test("check:affected dry-run lists the boards conformance would check", () => {
  const repo = createWorkspaceRepo();
  addConformanceTarget(repo);
  git(repo, ["checkout", "-q", "-b", "feat/dry-run"]);
  writeFiles(repo, { "apps/web/src/ui/desk-thing.tsx": "export const DeskThing = 2;\n" });

  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI, "--dry-run", "--json"], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).conformance, { boards: ["DeskThing"] });
});

test("check:affected schedules test:docs when markdown docs change", async () => {
  const { buildAffectedSteps, planAffected } = await import("./check-affected.mjs");
  const repo = createWorkspaceRepo();
  writeFiles(repo, { "tooling/tests/docs.test.mjs": "export {};\n" });
  git(repo, ["add", "tooling/tests/docs.test.mjs"]);
  git(repo, ["commit", "-q", "-m", "add docs test fixture"]);

  git(repo, ["checkout", "-q", "-b", "feat/docs-only"]);
  writeFiles(repo, { "docs/adr/0054-example.md": "# ADR-0054\n" });

  const plan = planAffected({ cwd: repo });
  assert.equal(plan.docsCheck, true);
  const steps = buildAffectedSteps(repo, plan);
  const docsStep = steps.find((step) => step.name === "test:docs");
  assert.ok(docsStep, `expected test:docs step, got: ${steps.map((step) => step.name).join(", ")}`);
  assert.deepEqual(docsStep.args, ["run", "--project", "tooling", "tooling/tests/docs.test.mjs"]);
});

/** Adds a Cargo workspace on main where `sigo` depends on `sigo-types`, then switches to a branch. */
function createRustRepo() {
  const repo = createWorkspaceRepo();
  const crate = (name, extra = "") =>
    `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n${extra}`;
  writeFiles(repo, {
    "Cargo.toml": '[workspace]\nresolver = "3"\nmembers = ["crates/*"]\n',
    "crates/sigo-types/Cargo.toml": crate("sigo-types"),
    "crates/sigo-types/src/lib.rs": "",
    "crates/sigo/Cargo.toml": crate(
      "sigo",
      '[dependencies]\nsigo-types = { path = "../sigo-types" }\n',
    ),
    "crates/sigo/src/lib.rs": "",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "add crates"]);
  git(repo, ["checkout", "-q", "-b", "feat/rust"]);
  return repo;
}

/** Runs check:affected with a cargo that records its commands; only `cargo metadata` is real. */
function runWithFakeCargo(repo, { missing = "", failing = "" } = {}) {
  const bin = join(repo, ".scratch/bin");
  const log = join(repo, ".scratch/cargo.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "cargo"),
    `#!/bin/sh
if [ "$1" = metadata ]; then PATH="$REAL_PATH" exec cargo "$@"; fi
[ "$1" = "$FAKE_MISSING" ] && exit 101
[ "$1" = --version ] || [ "$2" = --version ] && exit 0
echo "$*" >> "$FAKE_LOG"
[ "$1" = "$FAKE_FAILING" ] && { echo "error: $1 failed" >&2; exit 7; }
exit 0
`,
    { mode: 0o755 },
  );
  const { CI: _ci, ...env } = process.env;
  const result = spawnSync(process.execPath, [CHECK_AFFECTED_CLI], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...env,
      PATH: `${bin}:${env.PATH}`,
      REAL_PATH: env.PATH,
      FAKE_LOG: log,
      FAKE_MISSING: missing,
      FAKE_FAILING: failing,
    },
  });
  return { ...result, commands: nonEmptyLines(readFileSync(log, "utf8")) };
}

test("check:affected runs the Rust checks only for affected crates", () => {
  const repo = createRustRepo();
  writeFiles(repo, { "crates/sigo/src/lib.rs": "// changed\n" });
  const leaf = runWithFakeCargo(repo);
  assert.equal(leaf.status, 0, leaf.stderr);
  assert.match(leaf.stdout, /^check:affected:\s+ok\b.*1 crate\b/);
  assert.deepEqual(leaf.commands, [
    "fmt -p sigo --check",
    "clippy --locked -p sigo --lib --bins -- -D warnings",
    "clippy --locked -p sigo --tests --examples -- -D warnings -A clippy::unwrap_used -A clippy::expect_used -A clippy::panic",
    "nextest run --locked -p sigo --no-tests=pass",
    "test --doc --locked -p sigo",
  ]);

  writeFiles(repo, { "crates/sigo-types/src/lib.rs": "// changed\n" });
  const base = runWithFakeCargo(repo);
  assert.equal(base.status, 0, base.stderr);
  assert.ok(base.commands.includes("fmt -p sigo -p sigo-types --check"), base.commands.join("\n"));
});

test("check:affected runs the whole Rust gate for a global Rust input", () => {
  const repo = createRustRepo();
  writeFiles(repo, { "deny.toml": "" });
  const { status, stdout, stderr, commands } = runWithFakeCargo(repo);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /all crates/);
  assert.ok(commands.includes("nextest run --locked --workspace"));
  assert.ok(commands.includes("deny check"));
});

test("check:affected runs no Rust check without a Rust change", () => {
  const repo = createRustRepo();
  writeFiles(repo, { "contexts/alpha/src/index.ts": "export const alpha = 10;\n" });
  const { status, stderr, commands } = runWithFakeCargo(repo);
  assert.equal(status, 0, stderr);
  assert.deepEqual(commands, []);
});

test("check:affected fails when a Rust check fails", () => {
  const repo = createRustRepo();
  writeFiles(repo, { "crates/sigo/src/lib.rs": "// changed\n" });
  const { status, stderr } = runWithFakeCargo(repo, { failing: "clippy" });
  assert.notEqual(status, 0);
  assert.match(stderr, /clippy failed/);
});

test("check:affected still prints the notice for a degraded Rust run", () => {
  const repo = createRustRepo();
  writeFiles(repo, { "crates/sigo/src/lib.rs": "// changed\n" });
  const { status, stdout, stderr, commands } = runWithFakeCargo(repo, { missing: "nextest" });
  assert.equal(status, 0, stderr);
  assert.ok(commands.includes("test --locked -p sigo"));
  assert.equal(stdout.match(/\[WARNING\] cargo-nextest not found/g)?.length, 1, stdout);
});

test("check:affected schedules full rust:check for scope all and scoped cargo steps for partial scope", async () => {
  const { buildAffectedSteps } = await import("./check-affected.mjs");
  const repo = createWorkspaceRepo();
  const basePlan = {
    changedFiles: [],
    existingChangedFiles: [],
    allPackages: false,
    packages: [],
    packageDirs: [],
    rootTooling: false,
    docsCheck: false,
    rootLintFiles: [],
    design: { mode: "none", boards: [] },
    boardLead: [],
    conformance: { boards: [] },
    graph: { dirByName: new Map(), scriptsByName: new Map(), rootScripts: {} },
  };

  const allSteps = buildAffectedSteps(repo, {
    ...basePlan,
    rust: {
      scope: "all",
      crates: ["sigo", "sigo-daemon"],
      includesWasmRenderer: true,
      reasons: ["Global Rust input: Cargo.toml"],
    },
  });
  assert.deepEqual(allSteps, [
    { name: "rust:check", command: "pnpm", args: ["run", "--silent", "rust:check"] },
  ]);

  const partialNextestSteps = buildAffectedSteps(
    repo,
    {
      ...basePlan,
      rust: {
        scope: "partial",
        crates: ["sigo", "sigo-protocol"],
        includesWasmRenderer: false,
        reasons: ["External Rust input (sigo-protocol): proto/sigo/v1/daemon.proto"],
      },
    },
    { hasNextest: true },
  );
  assert.deepEqual(partialNextestSteps, [
    { name: "rust:fmt", command: "cargo", args: ["fmt", "--all", "--check"] },
    {
      name: "rust:clippy",
      command: "cargo",
      args: [
        "clippy",
        "--locked",
        "-p",
        "sigo",
        "-p",
        "sigo-protocol",
        "--all-targets",
        "--",
        "-D",
        "warnings",
      ],
    },
    {
      name: "rust:nextest",
      command: "cargo",
      args: ["nextest", "run", "--locked", "-p", "sigo", "-p", "sigo-protocol"],
    },
    {
      name: "rust:doctest",
      command: "cargo",
      args: ["test", "--doc", "--locked", "-p", "sigo", "-p", "sigo-protocol"],
    },
  ]);

  const partialFallbackWasmSteps = buildAffectedSteps(
    repo,
    {
      ...basePlan,
      rust: {
        scope: "partial",
        crates: ["sigo-terminal-renderer"],
        includesWasmRenderer: true,
        reasons: ["sigo-terminal-renderer: crates/sigo-terminal-renderer/src/lib.rs"],
      },
    },
    { hasNextest: false },
  );
  assert.deepEqual(partialFallbackWasmSteps, [
    { name: "rust:fmt", command: "cargo", args: ["fmt", "--all", "--check"] },
    {
      name: "rust:clippy",
      command: "cargo",
      args: [
        "clippy",
        "--locked",
        "-p",
        "sigo-terminal-renderer",
        "--all-targets",
        "--",
        "-D",
        "warnings",
      ],
    },
    {
      name: "rust:test",
      command: "cargo",
      args: ["test", "--locked", "-p", "sigo-terminal-renderer"],
    },
    {
      name: "rust:clippy:wasm",
      command: "cargo",
      args: [
        "clippy",
        "--locked",
        "-p",
        "sigo-terminal-renderer",
        "--target",
        "wasm32-unknown-unknown",
        "--",
        "-D",
        "warnings",
      ],
    },
  ]);
});

test("check:affected reuses unscoped quick-gate steps whose inputs changed", async () => {
  const { buildAffectedSteps } = await import("./check-affected.mjs");
  const repo = createWorkspaceRepo();
  const rootScripts = Object.fromEntries(
    ["proto:gen", "proto:lint", "proto:breaking", "db:check", "terms:check"].map((name) => [
      name,
      "echo ok",
    ]),
  );
  const plan = (changedFiles) => ({
    changedFiles,
    existingChangedFiles: [],
    allPackages: false,
    packages: [],
    packageDirs: [],
    rootTooling: false,
    docsCheck: false,
    rootLintFiles: [],
    design: { mode: "none", boards: [] },
    rust: { all: false, crates: [] },
    graph: { dirByName: new Map(), scriptsByName: new Map(), rootScripts },
  });
  const names = (changedFiles) =>
    buildAffectedSteps(repo, plan(changedFiles), { hasNextest: false }).map((step) => step.name);

  // Proto generation runs before the scoped checks that read generated code.
  assert.deepEqual(names(["proto/sigo/v1/daemon.proto"]), [
    "proto:gen",
    "proto:lint",
    "proto:breaking",
  ]);
  // Migration changes run the D1 drift and terminology checks after the scoped checks.
  assert.deepEqual(names(["apps/server/migrations/0042_tags.sql"]), ["db:check", "terms:check"]);
  // Steps whose scripts this checkout does not define are skipped (tokens:check here).
  assert.deepEqual(names(["packages/design-tokens/src/tokens.ts"]), []);
  // Unrelated files schedule no gate steps.
  assert.deepEqual(names(["README.md"]), []);
});
