// Lifecycle tests run against temporary git repositories and a stub tracker (never touching real tickets).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, test, vi } from "vitest";

import { checkProof, quickCheckProof, runCheck } from "../check/check.mjs";
import { runQuickCheck } from "../check/quick-check.mjs";
import { dirtyPaths } from "./git.mjs";
import {
  Blocked,
  cleanup,
  close,
  evidencePath,
  land,
  parseGreenCi,
  resolveBranch,
  start,
} from "./lifecycle.mjs";
import { hasState, loadState, saveState, stateFile } from "./pipeline/state.mjs";

// Each test runs multiple real git subprocesses (worktree, commit, check recording), which can exceed 5s under concurrency.
vi.setConfig({ testTimeout: 30_000 });

/** Avoid querying the host process table in lifecycle tests; leftover detection is covered by processes.test.mjs. */
const noProcesses = () => [];

const run = (cwd, args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let root;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-ticket-test-")));
  run(root, ["init", "-q", "-b", "main"]);
  run(root, ["config", "user.email", "test@example.com"]);
  run(root, ["config", "user.name", "test"]);
  run(root, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(root, ".gitignore"), ".scratch/\nnode_modules/\n");
  writeFileSync(join(root, "README.md"), "x\n");
  run(root, ["add", "-A"]);
  run(root, ["commit", "-q", "-m", "init"]);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const DESCRIPTION =
  "## Acceptance Criteria\n\n- [ ] Runs cleanly\n- [ ] Physical device\n\n## Blocked by\n\nNone\n";
const LEGACY_DESCRIPTION = "## 验收标准\n\n- [ ] 能跑\n- [ ] 真机\n\n## 阻塞于\n\n无\n";

function fakeTracker(list) {
  const issues = new Map(list.map((issue) => [issue.identifier, structuredClone(issue)]));
  const comments = new Map();
  const writes = [];
  const find = (id) => {
    const issue = issues.get(id) ?? [...issues.values()].find((item) => item.id === id);
    if (!issue) throw new Error(`Ticket ${id} not found`);
    return issue;
  };
  return {
    dryRun: false,
    writes,
    issues,
    get: (id) => structuredClone(find(id)),
    children: (id) => ({
      stages: [],
      unstaged: [...issues.values()].filter((item) => item.parent_issue_id === find(id).id),
    }),
    comments: (id) => comments.get(id) ?? [],
    setStatus: (id, status) => {
      writes.push(["status", id, status]);
      find(id).status = status;
    },
    setDescription: (id, description) => {
      writes.push(["description", id]);
      find(id).description = description;
    },
    addComment: (id, content, options) => {
      writes.push(["comment", id]);
      comments.set(id, [
        ...(comments.get(id) ?? []),
        {
          content: options?.attachments.length
            ? content + "\nPublished attachment cards."
            : content,
          attachments: options?.attachments,
          created_at: "2026-11-25T00:00:00Z",
        },
      ]);
    },
  };
}

const issue = (n, overrides = {}) => ({
  id: `uuid-${n}`,
  identifier: `SIGO-${n}`,
  number: n,
  status: "todo",
  parent_issue_id: null,
  labels: [{ name: "ready-for-agent" }],
  description: DESCRIPTION,
  ...overrides,
});

const createWorktree = (repo, branch) => {
  const dir = join(repo, ".scratch", "worktrees", branch.replaceAll("/", "-"));
  run(repo, ["worktree", "add", "-q", "-b", branch, dir, "main"]);
  return dir;
};
const noInstall = () => {};

function startTicket(tracker, id, options = {}) {
  return start(id, { cwd: root, tracker, createWorktree, install: noInstall, ...options });
}

function commitFeature(dir, id, content = "feature\n") {
  writeFileSync(join(dir, "feature.txt"), content);
  run(dir, ["add", "feature.txt"]);
  run(dir, ["commit", "-q", "-m", `feat: feature (${id})`]);
}

function commitAndCheck(dir, id, status = 0) {
  writeFileSync(join(dir, `${id}.txt`), id);
  run(dir, ["add", "-A"]);
  run(dir, ["commit", "-q", "-m", `feat: x (${id})`]);
  runCheck(dir, { run: () => status });
}

function fillEvidence(dir, id, { real = "[x] Physical device → installed on device" } = {}) {
  writeFileSync(
    evidencePath(dir, id),
    `## Acceptance Evidence ${id}\n\n- Commands & Results:\n  - \`node x\` → ok\n- Acceptance Criteria:\n` +
      `  - [x] Runs cleanly → ok\n  - ${real}\n- Deviations:\n  None\n- Transitional Artifacts:\n  None\n- Unverified:\n  None\n`,
  );
}

test("start validates preconditions, creates worktree, sets in_progress, generates English template, and reuses on rerun", () => {
  const tracker = fakeTracker([issue(1)]);
  const lines = [];
  const dir = startTicket(tracker, "SIGO-1", {
    boards: ["TerminalViewport"],
    log: (line) => lines.push(line),
  });
  assert.ok(lines.some((line) => line.includes("TerminalViewport: missing spec or source file")));
  assert.ok(dir.endsWith(join(".scratch", "worktrees", "feat-sigo-1")));
  const template = readFileSync(evidencePath(dir, "SIGO-1"), "utf8");
  assert.match(template, / {2}- \[ \] Physical device → $/m);
  assert.match(
    template,
    /Verification plan at start: collector .*availability .*devices or reference images/,
  );
  assert.deepEqual(tracker.writes, [["status", "SIGO-1", "in_progress"]]);

  assert.equal(startTicket(tracker, "SIGO-1"), dir);
  assert.equal(tracker.writes.length, 1);
});

test("start refuses without writing anything when preconditions fail (including legacy Chinese blockers)", () => {
  const tracker = fakeTracker([
    issue(1, { description: LEGACY_DESCRIPTION.replace("无", "SIGO-2") }),
    issue(2, { status: "in_progress" }),
  ]);
  assert.throws(() => startTicket(tracker, "SIGO-1"), /Blocked by SIGO-2 \(in_progress\)/);
  assert.deepEqual(tracker.writes, []);
  assert.equal(existsSync(join(root, ".scratch", "worktrees")), false);
});

test("start --here refuses to start on main", () => {
  assert.throws(
    () => startTicket(fakeTracker([issue(1)]), "SIGO-1", { here: true }),
    /--here cannot start on main/,
  );
});

test("close requires a commit, clean tree, and valid evidence; writes once and reuses cleanly", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");

  assert.throws(
    () => close("SIGO-1", { cwd: dir, processes: noProcesses, tracker }),
    /No commit in main\.\.HEAD mentions SIGO-1/,
  );
  commitAndCheck(dir, "SIGO-1");
  assert.throws(
    () => close("SIGO-1", { cwd: dir, processes: noProcesses, tracker }),
    /Evidence .* needs fixes/,
  );

  fillEvidence(dir, "SIGO-1");
  writeFileSync(join(dir, "stray.txt"), "x");
  assert.throws(
    () => close("SIGO-1", { cwd: dir, processes: noProcesses, tracker }),
    /Working tree is dirty: stray.txt/,
  );
  rmSync(join(dir, "stray.txt"));

  const report = close("SIGO-1", { cwd: dir, processes: noProcesses, tracker });
  assert.equal(report.exitCode, 0, report.text);
  assert.match(report.text, /SIGO-1 → done/);
  assert.match(report.text, /Multica ticket updates completed\.\n\nClosing audit passed/);
  assert.match(tracker.comments("SIGO-1")[0].content, /- Quality gate: `pnpm check:full` passed/);
  assert.match(
    tracker.issues.get("SIGO-1").description,
    /- \[x\] Runs cleanly\n- \[x\] Physical device/,
  );
  assert.deepEqual(tracker.writes.slice(1), [
    ["description", "SIGO-1"],
    ["comment", "SIGO-1"],
    ["status", "SIGO-1", "done"],
  ]);

  const residual = close("SIGO-1", {
    cwd: dir,
    processes: () => [{ pid: 22, ppid: 1, cwd: dir, tty: "??", executable: "node" }],
    tracker,
  });
  assert.equal(residual.exitCode, 1);
  assert.match(
    residual.text,
    /Multica ticket updates completed\.\n\nClosing audit found follow-up items/,
  );
  assert.equal(tracker.writes.length, 4);
});

test("close supports legacy Chinese ticket and legacy Chinese evidence end-to-end", () => {
  const tracker = fakeTracker([issue(1, { description: LEGACY_DESCRIPTION })]);
  const dir = startTicket(tracker, "SIGO-1");
  commitAndCheck(dir, "SIGO-1");
  writeFileSync(
    evidencePath(dir, "SIGO-1"),
    "## 验收证据 SIGO-1\n\n- 命令与结果：\n  - `node x` → ok\n- 验收对照：\n" +
      "  - [x] 能跑 → ok\n  - [~] 真机 → 模拟器验证（偏差 1）\n- 偏差：\n  1. 缺真机\n- 过渡物：\n  无\n- 未验证：\n  无\n",
  );
  const report = close("SIGO-1", { cwd: dir, processes: noProcesses, tracker });
  assert.equal(report.exitCode, 0, report.text);
  assert.match(
    tracker.issues.get("SIGO-1").description,
    /- \[x\] 能跑\n- \[x\] 真机 \(partial: see deviation 1\)/,
  );
});

test("deferred review records pending verification without running a gate or permitting completion", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  commitFeature(dir, "SIGO-1");
  fillEvidence(dir, "SIGO-1");
  const unexpectedCheck = () => assert.fail("review must not run a quality gate");
  const options = {
    cwd: dir,
    tracker,
    processes: noProcesses,
    deferCheck: true,
    fastCheck: unexpectedCheck,
    ciCheck: unexpectedCheck,
  };
  assert.throws(() => close("SIGO-1", options), /requires --in-review/);
  const report = close("SIGO-1", { ...options, inReview: true });
  assert.equal(report.exitCode, 0, report.text);
  assert.equal(tracker.issues.get("SIGO-1").status, "in_review");
  assert.match(tracker.comments("SIGO-1")[0].content, /Quality gate: .*pnpm check.*deferred/);
  assert.equal(quickCheckProof(dir).ok, false);
  assert.throws(
    () =>
      close("SIGO-1", {
        ...options,
        deferCheck: false,
        ciCheck: () => null,
        fastCheck: () => false,
      }),
    /pnpm check failed/,
  );
  assert.equal(tracker.issues.get("SIGO-1").status, "in_review");
});

test("close rejects failing check and missing commits; unverified criteria require --in-review", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  const options = { cwd: dir, processes: noProcesses, tracker };
  fillEvidence(dir, "SIGO-1");
  runCheck(dir, { run: () => 0 });
  assert.throws(() => close("SIGO-1", options), /No commit in main\.\.HEAD mentions SIGO-1/);

  commitFeature(dir, "SIGO-1");
  assert.throws(() => close("SIGO-1", { ...options, fastCheck: () => false }), /pnpm check failed/);

  // Unverified criteria block before the gate runs.
  fillEvidence(dir, "SIGO-1", { real: "[ ] Physical device → no device" });
  const unexpectedCheck = () => assert.fail("pnpm check must not run");
  assert.throws(
    () => close("SIGO-1", { ...options, fastCheck: unexpectedCheck }),
    /Unverified acceptance criteria remain:\n- Physical device/,
  );
  const report = close("SIGO-1", { ...options, fastCheck: () => true, inReview: true });
  assert.equal(report.exitCode, 0, report.text);
  assert.match(report.text, /SIGO-1 → in_review/);
  assert.match(report.text, /⚠ Checkboxes: 1 unchecked \(in_review\)/);
  assert.match(
    tracker.issues.get("SIGO-1").description,
    /- \[x\] Runs cleanly\n- \[ \] Physical device/,
  );
});

test("close attaches only selected evidence and avoids re-uploading on retry", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  commitAndCheck(dir, "SIGO-1");
  fillEvidence(dir, "SIGO-1");
  const capture = join(".scratch", "ticket", "SIGO-1", "capture.png");
  const probe = join(".scratch", "ticket", "SIGO-1", "probe.txt");
  writeFileSync(join(dir, capture), "screenshot fixture");
  writeFileSync(join(dir, probe), "probe fixture");
  const options = { cwd: dir, tracker, processes: noProcesses };
  assert.equal(close("SIGO-1", options).exitCode, 0);

  assert.equal(close("SIGO-1", { ...options, attachments: [capture, probe] }).exitCode, 0);
  assert.equal(close("SIGO-1", { ...options, attachments: [probe, capture, probe] }).exitCode, 0);

  const comments = tracker.comments("SIGO-1");
  assert.equal(comments.length, 2);
  assert.deepEqual(comments[1].attachments, [capture, probe]);
});

test("close rejects attachment paths that leave the ticket directory before updating the tracker", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  commitAndCheck(dir, "SIGO-1");
  fillEvidence(dir, "SIGO-1");
  const outside = join(dir, ".scratch", "outside.txt");
  writeFileSync(outside, "unselected content");
  const link = join(".scratch", "ticket", "SIGO-1", "link.txt");
  const invalid = [outside, join(".scratch", "outside.txt"), join(".scratch", "ticket", "SIGO-1")];
  if (process.platform !== "win32") {
    symlinkSync(outside, join(dir, link));
    invalid.push(link);
  }

  for (const file of invalid) {
    assert.throws(
      () => close("SIGO-1", { cwd: dir, tracker, processes: noProcesses, attachments: [file] }),
      /Attachment.*regular file.*ticket evidence/,
    );
  }
  assert.deepEqual(tracker.writes, [["status", "SIGO-1", "in_progress"]]);
});

test("close --blocked accepts unfilled template before starting work and passes audit", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  const report = close("SIGO-1", {
    cwd: dir,
    processes: noProcesses,
    tracker,
    blocked: "no physical device",
  });
  assert.equal(report.exitCode, 0, report.text);
  assert.equal(tracker.issues.get("SIGO-1").status, "blocked");
  const comment = tracker.comments("SIGO-1")[0].content;
  assert.match(comment, /- Blocked: no physical device\n[\s\S]*- Quality gate: Not run/);
  assert.doesNotMatch(comment, /<command>/);
});

const CLOSE_TARGETS = [
  { status: "done", inReview: false },
  { status: "in_review", inReview: true },
];

test.each(CLOSE_TARGETS)(
  "close to $status runs pnpm check and leaves the full suite to scheduled CI",
  ({ status, inReview }) => {
    const tracker = fakeTracker([issue(1)]);
    const dir = startTicket(tracker, "SIGO-1");
    commitFeature(dir, "SIGO-1");
    fillEvidence(dir, "SIGO-1");
    let checks = 0;
    const result = close("SIGO-1", {
      cwd: dir,
      tracker,
      processes: noProcesses,
      inReview,
      fastCheck: (cwd) => {
        assert.equal(cwd, dir);
        checks++;
        return true;
      },
    });
    assert.equal(result.exitCode, 0, result.text);
    assert.equal(checks, 1);
    assert.equal(tracker.issues.get("SIGO-1").status, status);
    const comment = tracker.comments("SIGO-1")[0].content;
    assert.match(comment, /- Quality gate: `pnpm check` passed; .*scheduled CI/);
    assert.doesNotMatch(comment, /check:full/);
    assert.equal(checkProof(dir).ok, false);
  },
);

test("a failed pnpm check:full record is not proof; close falls back to pnpm check", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  commitAndCheck(dir, "SIGO-1", 1);
  fillEvidence(dir, "SIGO-1");
  const options = { cwd: dir, tracker, processes: noProcesses };
  assert.throws(() => close("SIGO-1", { ...options, fastCheck: () => false }), /pnpm check failed/);
  assert.equal(close("SIGO-1", { ...options, fastCheck: () => true }).exitCode, 0);
  assert.doesNotMatch(tracker.comments("SIGO-1")[0].content, /check:full/);
});

test.each(CLOSE_TARGETS)(
  "close to $status refuses to write if pnpm check fails or the tree changes mid-check",
  ({ inReview }) => {
    const tracker = fakeTracker([issue(1)]);
    const dir = startTicket(tracker, "SIGO-1");
    commitFeature(dir, "SIGO-1");
    fillEvidence(dir, "SIGO-1");
    const options = { cwd: dir, tracker, processes: noProcesses, inReview };
    assert.throws(
      () => close("SIGO-1", { ...options, fastCheck: () => false }),
      /pnpm check failed/,
    );
    assert.throws(
      () =>
        close("SIGO-1", {
          ...options,
          fastCheck: () => {
            writeFileSync(join(dir, "README.md"), "changed\n");
            return true;
          },
        }),
      /Working tree changed during pnpm check/,
    );
    assert.deepEqual(tracker.writes, [["status", "SIGO-1", "in_progress"]]);
  },
);

test("close reuses the pnpm check record for a matching tree and invalidates it on a new commit", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  commitFeature(dir, "SIGO-1");
  fillEvidence(dir, "SIGO-1");

  assert.equal(runQuickCheck(dir, { held: false, run: () => 0 }), 0);
  assert.equal(quickCheckProof(dir).ok, true);

  let checks = 0;
  const options = {
    cwd: dir,
    tracker,
    processes: noProcesses,
    fastCheck: () => {
      checks++;
      return true;
    },
  };
  for (const { status, inReview } of CLOSE_TARGETS.toReversed()) {
    const result = close("SIGO-1", { ...options, inReview });
    assert.equal(result.exitCode, 0, result.text);
    assert.match(result.text, /Reusing pnpm check record/);
    assert.equal(tracker.issues.get("SIGO-1").status, status);
  }
  assert.equal(checks, 0);

  commitFeature(dir, "SIGO-1", "feature-v2\n");
  close("SIGO-1", options);
  assert.equal(checks, 1);
});

test.each(CLOSE_TARGETS)(
  "close to $status with --dry-run reports a cache miss without running pnpm check",
  ({ inReview }) => {
    const tracker = fakeTracker([issue(1)]);
    const dir = startTicket(tracker, "SIGO-1");
    commitFeature(dir, "SIGO-1");
    fillEvidence(dir, "SIGO-1");

    tracker.dryRun = true;
    const result = close("SIGO-1", {
      cwd: dir,
      tracker,
      processes: noProcesses,
      inReview,
      fastCheck: () => assert.fail("pnpm check must not run"),
    });
    assert.equal(result.exitCode, 0, result.text);
    assert.match(result.text, /No cached pnpm check record/);
    assert.match(result.text, /dry-run/);
  },
);

test.each(CLOSE_TARGETS)(
  "close to $status accepts green CI for the exact commit instead of running pnpm check",
  ({ status, inReview }) => {
    const tracker = fakeTracker([issue(1)]);
    const dir = startTicket(tracker, "SIGO-1");
    commitFeature(dir, "SIGO-1");
    fillEvidence(dir, "SIGO-1");
    const asked = [];
    const options = {
      cwd: dir,
      tracker,
      processes: noProcesses,
      inReview,
      fastCheck: () => assert.fail("pnpm check must not run"),
      ciCheck: (cwd, sha) => {
        asked.push([cwd, sha]);
        return { url: "https://ci.example/1" };
      },
    };
    const result = close("SIGO-1", options);
    assert.equal(result.exitCode, 0, result.text);
    assert.deepEqual(asked, [[dir, run(dir, ["rev-parse", "HEAD"])]]);
    assert.equal(tracker.issues.get("SIGO-1").status, status);
    assert.match(
      tracker.comments("SIGO-1")[0].content,
      /- Quality gate: CI passed for this commit \(https:\/\/ci\.example\/1\); `pnpm check` was not run locally/,
    );

    writeFileSync(join(dir, "README.md"), "uncommitted\n");
    assert.throws(() => close("SIGO-1", options), Blocked);
    assert.equal(asked.length, 1);
  },
);

test("only a completed, successful ci-ok from GitHub Actions on the same commit is proof", () => {
  const green = {
    name: "ci-ok",
    head_sha: "abc",
    status: "completed",
    conclusion: "success",
    html_url: "https://ci.example/1",
    app: { slug: "github-actions" },
  };
  const parse = (...runs) => parseGreenCi({ check_runs: runs }, "abc");
  assert.deepEqual(parse(green), { url: "https://ci.example/1" });
  assert.equal(parse(), null);
  assert.equal(parse({ ...green, head_sha: "def" }), null);
  assert.equal(parse({ ...green, name: "lint" }), null);
  assert.equal(parse({ ...green, app: { slug: "other" } }), null);
  assert.equal(parse({ ...green, conclusion: "failure" }), null);
  assert.equal(parse(green, { ...green, status: "in_progress", conclusion: null }), null);
  assert.equal(parseGreenCi({ message: "Not Found" }, "abc"), null);
});

test("parent ticket recognizes commits tagged with child ticket IDs", () => {
  const tracker = fakeTracker([
    issue(10, { status: "in_progress" }),
    issue(11, { parent_issue_id: "uuid-10", status: "done" }),
  ]);
  const dir = createWorktree(root, "feat/sigo-10-pipeline");
  start("SIGO-10", { cwd: dir, processes: noProcesses, tracker, here: true });
  commitAndCheck(dir, "SIGO-11");
  fillEvidence(dir, "SIGO-10");
  const report = close("SIGO-10", { cwd: dir, processes: noProcesses, tracker });
  assert.equal(report.exitCode, 0, report.text);
  assert.match(report.text, /✓ Commits: \w+ feat: x \(SIGO-11\)/);
});

test("start reuses unique feat/sigo-<n>-* branch and stops when multiple match", () => {
  const tracker = fakeTracker([issue(10)]);
  const dir = createWorktree(root, "feat/sigo-10-pipeline");
  assert.equal(startTicket(tracker, "SIGO-10"), dir);
  run(root, ["branch", "feat/sigo-10"]);
  assert.throws(() => startTicket(tracker, "SIGO-10"), /Multiple branches match SIGO-10/);
});

test("cleanup stops without removing worktree if primary checkout is not on main", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  run(root, ["switch", "-q", "-c", "feat/other"]);
  assert.throws(
    () => cleanup("SIGO-1", { cwd: root }),
    /Primary checkout is not on main \(feat\/other\)/,
  );
  assert.ok(existsSync(dir));
});

test("dirtyPaths preserves raw filenames with unicode, spaces, and renames", () => {
  writeFileSync(join(root, "设计 稿.md"), "x");
  run(root, ["mv", "README.md", "README2.md"]);
  assert.deepEqual(new Set(dirtyPaths(root)), new Set(["README2.md", "设计 稿.md"]));
});

test("pipeline child ticket with --here shares parent worktree and releases pipeline state on close", () => {
  const tracker = fakeTracker([
    issue(10, { status: "in_progress" }),
    issue(11, { parent_issue_id: "uuid-10" }),
  ]);
  const dir = createWorktree(root, "feat/sigo-10-pipeline");
  saveState(dir, "SIGO-10", {
    parent: "SIGO-10",
    base: "x",
    resolved: [],
    tickets: [{ id: "SIGO-11", status: "running", line: "main", model: "opus", commit: "" }],
  });
  assert.equal(start("SIGO-11", { cwd: dir, processes: noProcesses, tracker, here: true }), dir);
  commitAndCheck(dir, "SIGO-11");
  fillEvidence(dir, "SIGO-11");
  close("SIGO-11", { cwd: dir, processes: noProcesses, tracker });
  const ticket = loadState(dir, "SIGO-10").tickets[0];
  assert.equal(ticket.status, "done");
  assert.equal(ticket.commit, run(dir, ["rev-parse", "--short", "HEAD"]));
  const persisted = JSON.parse(readFileSync(stateFile(dir, "SIGO-10"), "utf8"));
  assert.equal(Object.hasOwn(persisted.tickets[0], "model"), false);
});

test("parent landed before close uses pipeline base SHA to locate child commits", () => {
  const tracker = fakeTracker([
    issue(10, { status: "in_progress" }),
    issue(11, { parent_issue_id: "uuid-10", status: "done" }),
  ]);
  const base = run(root, ["rev-parse", "HEAD"]);
  const dir = createWorktree(root, "feat/sigo-10-pipeline");
  saveState(dir, "SIGO-10", { parent: "SIGO-10", base, tickets: [] });
  start("SIGO-10", { cwd: dir, processes: noProcesses, tracker, here: true });
  commitAndCheck(dir, "SIGO-11");
  fillEvidence(dir, "SIGO-10");
  assert.match(
    land("SIGO-10", { cwd: dir, fastCheck: () => true }),
    /fast-forward merged into main/,
  );

  const report = close("SIGO-10", { cwd: dir, processes: noProcesses, tracker });
  assert.equal(report.exitCode, 0, report.text);
  assert.match(report.text, /✓ Commits: \w+ feat: x \(SIGO-11\)/);
});

test("land merges green ff-only branch; cleanup archives evidence and removes worktree & branch", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  writeFileSync(join(dir, "SIGO-1.txt"), "x");
  run(dir, ["add", "-A"]);
  run(dir, ["commit", "-q", "-m", "feat: x (SIGO-1)"]);
  assert.throws(
    () => land("SIGO-1", { cwd: dir, fastCheck: () => false }),
    /pnpm check failed for feat\/sigo-1/,
  );
  assert.throws(() => cleanup("SIGO-1", { cwd: dir }), /not merged into main yet/);

  runCheck(dir, { run: () => 0 });
  assert.ok(checkProof(root, "feat/sigo-1").ok);
  assert.match(
    land("SIGO-1", { cwd: dir, fastCheck: () => true }),
    /feat\/sigo-1 fast-forward merged into main/,
  );
  assert.equal(run(root, ["rev-parse", "main"]), run(dir, ["rev-parse", "HEAD"]));

  const removed = [];
  const out = cleanup("SIGO-1", {
    cwd: root,
    now: () => new Date("2026-11-25T01:02:03Z"),
    removeWorktree: (repo, path) => {
      removed.push(path);
      run(repo, ["worktree", "remove", path]);
    },
  });
  assert.deepEqual(removed, [dir]);
  assert.match(out, /Removed branch feat\/sigo-1/);
  assert.ok(
    existsSync(
      join(
        root,
        ".scratch",
        "ticket-archive",
        "feat-sigo-1-2026-11-25T010203.000Z",
        "SIGO-1",
        "evidence.md",
      ),
    ),
  );
});

test("land rejects branches that cannot fast-forward onto main", () => {
  const tracker = fakeTracker([issue(1)]);
  const dir = startTicket(tracker, "SIGO-1");
  commitAndCheck(dir, "SIGO-1");
  writeFileSync(join(root, "README.md"), "y\n");
  run(root, ["commit", "-q", "-am", "main moved"]);
  assert.throws(
    () => land("SIGO-1", { cwd: root, fastCheck: () => true }),
    /cannot fast-forward onto main; rebase onto main and re-run pnpm check$/,
  );
});

test("resolveBranch uniquely matches feat/sigo-<n> or feat/sigo-<n>-*", () => {
  run(root, ["branch", "feat/sigo-5-pipeline"]);
  assert.equal(resolveBranch(root, "SIGO-5"), "feat/sigo-5-pipeline");
  assert.throws(() => resolveBranch(root, "SIGO-50"), Blocked);
  run(root, ["branch", "feat/sigo-5"]);
  assert.throws(() => resolveBranch(root, "SIGO-5"), /Multiple branches/);
});

test("runCheck skips recording when working tree changes during execution", () => {
  const status = runCheck(root, {
    run: (cwd) => {
      mkdirSync(join(cwd, "src"), { recursive: true });
      writeFileSync(join(cwd, "src", "gen.ts"), "x");
      return 0;
    },
  });
  assert.equal(status, 1);
  assert.equal(checkProof(root).ok, false);
  assert.equal(hasState(root, "SIGO-1"), false);
});

test("close throws Blocked when .scratch/ticket/<ID>/on-main.json is corrupt or invalid", () => {
  const tracker = fakeTracker([issue(1)]);
  startTicket(tracker, "SIGO-1", { onMain: true });
  const metaPath = join(root, ".scratch", "ticket", "SIGO-1", "on-main.json");

  writeFileSync(metaPath, "{not valid json", "utf8");
  assert.throws(
    () => close("SIGO-1", { cwd: root, processes: noProcesses, tracker }),
    (error) => error instanceof Blocked && /Invalid on-main metadata/.test(error.message),
  );

  writeFileSync(metaPath, JSON.stringify({ base: "" }), "utf8");
  assert.throws(
    () => close("SIGO-1", { cwd: root, processes: noProcesses, tracker }),
    (error) => error instanceof Blocked && /Invalid on-main metadata/.test(error.message),
  );
});
