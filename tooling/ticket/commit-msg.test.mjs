import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { DEFAULT_TIMEOUT_MS, main } from "./commit-msg.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HOOK_PATH = join(REPO_ROOT, ".githooks", "commit-msg");

function withCommitMsg(content, fn) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sigo-commit-msg-")));
  const file = join(dir, "COMMIT_EDITMSG");
  writeFileSync(file, content, "utf8");
  return Promise.resolve()
    .then(() => fn(file, dir))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

test("prints a single reminder line and exits 0 when ticket is todo", async () => {
  await withCommitMsg("feat(tooling): add commit reminder (SIGO-561)\n", async (file) => {
    const err = [];
    const tracker = {
      get: (id) => ({ identifier: id, status: "todo" }),
    };

    const code = await main([file], {
      tracker,
      err: (text) => err.push(text),
    });

    assert.equal(code, 0);
    const lines = err.join("").trimEnd().split("\n");
    assert.equal(lines.length, 1);
    assert.match(lines[0], /SIGO-561/);
    assert.match(lines[0], /\btodo\b/);
  });
});

test("prints a single reminder line when ticket is backlog and deduplicates repeated IDs", async () => {
  await withCommitMsg("fix: SIGO-101 and SIGO-102 (SIGO-101)\n", async (file) => {
    const seen = [];
    const err = [];
    const statuses = new Map([
      ["SIGO-101", "backlog"],
      ["SIGO-102", "todo"],
    ]);
    const tracker = {
      get: (id) => {
        seen.push(id);
        return { identifier: id, status: statuses.get(id) };
      },
    };

    const code = await main([file], {
      tracker,
      err: (text) => err.push(text),
    });

    assert.equal(code, 0);
    assert.deepEqual(seen, ["SIGO-101", "SIGO-102"]);
    const lines = err.join("").trimEnd().split("\n");
    assert.equal(lines.length, 1);
    assert.match(lines[0], /SIGO-101 \(backlog\)/);
    assert.match(lines[0], /SIGO-102 \(todo\)/);
  });
});

test("prints nothing and exits 0 for in_progress and other non-remind statuses", async () => {
  for (const status of ["in_progress", "in_review", "done", "blocked", "cancelled"]) {
    await withCommitMsg(`feat: work on ticket (SIGO-200)\n`, async (file) => {
      const err = [];
      const tracker = {
        get: (id) => ({ identifier: id, status }),
      };

      const code = await main([file], {
        tracker,
        err: (text) => err.push(text),
      });

      assert.equal(code, 0);
      assert.equal(err.join(""), "", `unexpected output for status ${status}`);
    });
  }
});

test("prints nothing and skips tracker when subject has no ticket ID", async () => {
  const tracker = new Proxy(
    {},
    {
      get() {
        assert.fail("tracker should not be queried when subject has no ticket ID");
      },
    },
  );

  for (const content of [
    "chore: format docs\n",
    "chore: body-only reference\n\nRelates to SIGO-561\n",
    "# SIGO-561 commented subject\n",
    "",
  ]) {
    await withCommitMsg(content, async (file) => {
      const err = [];
      const code = await main([file], {
        tracker,
        err: (text) => err.push(text),
      });
      assert.equal(code, 0);
      assert.equal(err.join(""), "");
    });
  }

  const err = [];
  assert.equal(await main([], { tracker, err: (text) => err.push(text) }), 0);
  assert.equal(
    await main(["/nonexistent/path/COMMIT_EDITMSG"], { tracker, err: (text) => err.push(text) }),
    0,
  );
  assert.equal(err.join(""), "");
});

test("prints nothing and exits 0 when tracker is offline or throws", async () => {
  for (const tracker of [
    {
      get: () => {
        throw new Error("multica: not logged in");
      },
    },
    {
      get: () => Promise.reject(new Error("ENOTFOUND multica.sigla.pro")),
    },
  ]) {
    await withCommitMsg("feat: offline commit (SIGO-561)\n", async (file) => {
      const err = [];
      const code = await main([file], {
        tracker,
        err: (text) => err.push(text),
      });
      assert.equal(code, 0);
      assert.equal(err.join(""), "");
    });
  }
});

test("abandons slow lookups after the default 2-second timeout and exits 0 silently", async () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 2000);
  await withCommitMsg("feat: slow lookup (SIGO-561)\n", async (file) => {
    const err = [];
    let slowTimer;
    const tracker = {
      get: (id) =>
        new Promise((resolve) => {
          slowTimer = setTimeout(() => resolve({ identifier: id, status: "todo" }), 10_000);
        }),
    };

    const startedAt = Date.now();
    try {
      const code = await main([file], {
        tracker,
        err: (text) => err.push(text),
      });
      const elapsedMs = Date.now() - startedAt;

      assert.equal(code, 0);
      assert.equal(err.join(""), "");
      assert.ok(elapsedMs >= 1800, `expected ~2000ms timeout, finished in ${elapsedMs}ms`);
      assert.ok(elapsedMs < 5000, `expected timeout to cut off before 10s, took ${elapsedMs}ms`);
    } finally {
      clearTimeout(slowTimer);
    }
  });
});

test("executable .githooks/commit-msg and package.json prepare script work end-to-end", () => {
  accessSync(HOOK_PATH, fsConstants.X_OK);

  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(typeof pkg.scripts.prepare, "string");
  assert.match(pkg.scripts.prepare, /core\.hooksPath\s+\.githooks/);

  const nonGitDir = realpathSync(mkdtempSync(join(tmpdir(), "sigo-prepare-nongit-")));
  const gitDir = realpathSync(mkdtempSync(join(tmpdir(), "sigo-prepare-git-")));
  try {
    // prepare must exit 0 outside a git repository without error.
    execFileSync("sh", ["-c", pkg.scripts.prepare], { cwd: nonGitDir, stdio: "pipe" });

    // prepare sets core.hooksPath inside a git repository.
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: gitDir, stdio: "ignore" });
    execFileSync("sh", ["-c", pkg.scripts.prepare], { cwd: gitDir, stdio: "pipe" });
    const hooksPath = execFileSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: gitDir,
      encoding: "utf8",
    }).trim();
    assert.equal(hooksPath, ".githooks");

    const msgFile = join(gitDir, "COMMIT_EDITMSG");
    writeFileSync(msgFile, "feat: external contributor commit (SIGO-561)\n", "utf8");
    const nodeDir = dirname(process.execPath);

    // Without multica on PATH, the real hook exits 0 silently.
    const offline = spawnSync(HOOK_PATH, [msgFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { HOME: gitDir, PATH: `${nodeDir}:/usr/bin:/bin` },
    });
    assert.equal(offline.status, 0);
    assert.equal(offline.stdout, "");
    assert.equal(offline.stderr, "");

    // With a stub multica returning todo, the real hook prints one reminder line and exits 0.
    const binDir = join(gitDir, "bin");
    mkdirSync(binDir, { recursive: true });
    const fakeMultica = join(binDir, "multica");
    writeFileSync(
      fakeMultica,
      [
        "#!/usr/bin/env sh",
        'if [ "$1" = "workspace" ]; then',
        '  echo \'[{"id":"ws-1","slug":"sigo"}]\'',
        'elif [ "$1" = "issue" ] && [ "$2" = "get" ]; then',
        '  echo \'{"identifier":"SIGO-561","status":"todo"}\'',
        "else",
        "  exit 1",
        "fi",
        "",
      ].join("\n"),
      "utf8",
    );
    chmodSync(fakeMultica, 0o755);

    const reminded = spawnSync(HOOK_PATH, [msgFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { HOME: gitDir, PATH: `${binDir}:${nodeDir}:/usr/bin:/bin` },
    });
    assert.equal(reminded.status, 0);
    assert.equal(reminded.stdout, "");
    const lines = reminded.stderr.trimEnd().split("\n");
    assert.equal(lines.length, 1);
    assert.match(lines[0], /SIGO-561/);
    assert.match(lines[0], /\btodo\b/);
  } finally {
    rmSync(nonGitDir, { recursive: true, force: true });
    rmSync(gitDir, { recursive: true, force: true });
  }
});
