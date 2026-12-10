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

function addManifestTarget(repo, { exceptions = [] } = {}) {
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
            exceptions,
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
