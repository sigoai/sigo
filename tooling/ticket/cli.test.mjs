import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { test } from "vitest";

import { runCheck } from "../check/check.mjs";
import { runQuickCheck } from "../check/quick-check.mjs";
import { main, parseArgs } from "./cli.mjs";
import { evidenceTemplate } from "./evidence.mjs";
import { criteriaOf } from "./issue.mjs";
import { stateFile } from "./pipeline/state.mjs";

test("parseArgs parses subcommands, flags, valued options, and ticket IDs", () => {
  const close = parseArgs(["close", "SIGO-1", "--blocked", "no device", "--dry-run"]);
  assert.equal(close.command, "close");
  assert.equal(close.id, "SIGO-1");
  assert.equal(close.values.get("--blocked"), "no device");
  assert.ok(close.flags.has("--dry-run"));
  assert.equal(parseArgs(["check"]).command, "check");
  assert.deepEqual(
    parseArgs(["start", "SIGO-1", "--board", "TerminalViewport", "--board", "PaneCard"]).boards,
    ["TerminalViewport", "PaneCard"],
  );
  assert.deepEqual(parseArgs(["show", "SIGO-1"]).id, "SIGO-1");
  assert.deepEqual(parseArgs(["pipeline", "show", "SIGO-2"]), {
    command: "pipeline",
    rest: ["show", "SIGO-2"],
  });
});

test("parseArgs returns English usage errors for invalid commands, flags, values, or mutually exclusive flags", () => {
  for (const argv of [
    [],
    ["ship", "SIGO-1"],
    ["start", "SIGO-1", "--force"],
    ["start", "SIGO-1", "--here", "--on-main"],
    ["start", "SIGO-1", "--board", "../invalid"],
    ["land", "SIGO-1", "--branch"],
    ["close", "HERD-1"],
    ["close", "SIGO-1", "--in-review", "--blocked", "x"],
    ["check", "SIGO-1"],
  ]) {
    assert.ok(parseArgs(argv).error, argv.join(" "));
  }
});

test("show prints JSON for a single ticket via the tracker", () => {
  const lines = [];
  const tracker = {
    get: (id) => ({ identifier: id, title: "Test ticket", status: "in_review" }),
  };
  assert.equal(main(["show", "SIGO-195"], { tracker, out: (text) => lines.push(text) }), 0);
  assert.deepEqual(JSON.parse(lines.join("")), {
    identifier: "SIGO-195",
    title: "Test ticket",
    status: "in_review",
  });
});

test("evidence validates both English and legacy Chinese evidence files without modifying tracker", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-evidence-cli-")));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    const dir = join(root, ".scratch", "ticket", "SIGO-1");
    mkdirSync(dir, { recursive: true });
    const issue = { identifier: "SIGO-1", description: "- [ ] Verifiable" };
    const tracker = { get: () => issue };
    const file = join(dir, "evidence.md");
    writeFileSync(file, evidenceTemplate("SIGO-1", criteriaOf(issue.description)));
    const errors = [];
    assert.equal(
      main(["evidence", "SIGO-1"], { cwd: root, tracker, err: (s) => errors.push(s) }),
      1,
    );
    assert.match(errors.join(""), /template placeholders/);
    writeFileSync(
      file,
      readFileSync(file, "utf8")
        .replace("`<command>` → <actual output summary>", "`pnpm check` → passed")
        .replace("[ ] Verifiable →", "[x] Verifiable → verified"),
    );
    assert.equal(main(["evidence", "SIGO-1"], { cwd: root, tracker, out: () => {} }), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("usage errors exit with code 2 without touching tracker", () => {
  const errors = [];
  const tracker = new Proxy({}, { get: () => assert.fail("should not read tracker") });
  assert.equal(main(["close"], { tracker, err: (text) => errors.push(text) }), 2);
  assert.equal(
    main(["pipeline", "nope", "SIGO-1"], { tracker, err: (text) => errors.push(text) }),
    2,
  );
  assert.ok(errors.every((text) => text.includes("Usage:")));
});

test("pipeline environment errors propagate instead of turning into usage errors", () => {
  const tracker = {
    children: () => {
      throw new Error("multica: not logged in");
    },
  };
  assert.throws(
    () => main(["pipeline", "next", "SIGO-999999"], { tracker, err: () => {} }),
    /not logged in/,
  );
});

test("pipeline show reports malformed state files as usage errors", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-invalid-pipeline-")));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    const parent = "SIGO-900";
    const file = stateFile(root, parent);
    mkdirSync(dirname(file), { recursive: true });
    const base = { parent, base: "abc1234" };
    for (const [contents, expected] of [
      ["{", /Invalid JSON in pipeline state file/],
      [JSON.stringify(base), /Invalid pipeline state .* at tickets/],
      [JSON.stringify({ ...base, tickets: null }), /Invalid pipeline state .* at tickets/],
      [JSON.stringify({ ...base, tickets: [null] }), /Invalid pipeline state .* at tickets\.0/],
    ]) {
      writeFileSync(file, contents);
      const errors = [];
      const code = main(["pipeline", "show", parent], {
        cwd: root,
        tracker: {},
        err: (line) => errors.push(line),
      });
      assert.equal(code, 2);
      assert.match(errors.join(""), expected);
      assert.equal(readFileSync(file, "utf8"), contents);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pipeline plan warns after the table when parent ticket has no acceptance checkboxes", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-ticket-cli-")));
  const git = (args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  try {
    git(["init", "-q", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "test"]);
    git(["config", "commit.gpgsign", "false"]);
    writeFileSync(join(root, "README.md"), "x\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "init"]);
    const child = {
      identifier: "SIGO-901",
      number: 901,
      status: "todo",
      description: "- [ ] Runs cleanly\n\n## Blocked by\nNone",
      labels: [{ name: "ready-for-agent" }],
    };
    const tracker = {
      children: () => ({ stages: [{ stage: 1, issues: [child] }], unstaged: [] }),
      get: (id) => ({ identifier: id, description: "## User Stories\n\n1. As a user..." }),
    };
    const lines = [];
    assert.equal(
      main(["pipeline", "plan", "SIGO-900"], {
        cwd: root,
        tracker,
        out: (text) => lines.push(text),
      }),
      0,
    );
    assert.match(lines.join(""), /Parent ticket SIGO-900 has no `- \[ \]` acceptance criteria/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function initTempRepo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-ticket-on-main-")));
  const runGit = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  runGit(["init", "-q", "-b", "main"]);
  runGit(["config", "user.email", "test@example.com"]);
  runGit(["config", "user.name", "test"]);
  runGit(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(root, ".gitignore"), ".scratch/\n");
  writeFileSync(join(root, "README.md"), "init\n");
  runGit(["add", "-A"]);
  runGit(["commit", "-q", "-m", "init"]);
  return { root, runGit };
}

function createFakeTracker(list) {
  const issues = new Map(list.map((item) => [item.identifier, structuredClone(item)]));
  const comments = new Map();
  const writes = [];
  const find = (id) => {
    const found = issues.get(id) ?? [...issues.values()].find((item) => item.id === id);
    if (!found) throw new Error(`Ticket ${id} not found`);
    return found;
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
    addComment: (id, content) => {
      writes.push(["comment", id]);
      comments.set(id, [
        ...(comments.get(id) ?? []),
        { content, created_at: "2026-12-10T00:00:00Z" },
      ]);
    },
  };
}

const VALID_ISSUE = {
  id: "uuid-1",
  identifier: "SIGO-1",
  number: 1,
  status: "todo",
  parent_issue_id: null,
  labels: [{ name: "ready-for-agent" }],
  description: "## Acceptance Criteria\n\n- [ ] Works on main\n\n## Blocked by\n\nNone\n",
};

test("start --on-main on main sets in_progress, creates evidence template, and does not create a worktree", () => {
  const { root, runGit } = initTempRepo();
  try {
    const tracker = createFakeTracker([VALID_ISSUE]);
    const out = [];
    const err = [];
    const code = main(["start", "SIGO-1", "--on-main"], {
      cwd: root,
      tracker,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
    });
    assert.equal(code, 0, err.join(""));
    assert.equal(out.join("").trim(), root);
    assert.deepEqual(tracker.writes, [["status", "SIGO-1", "in_progress"]]);
    assert.equal(tracker.issues.get("SIGO-1").status, "in_progress");
    const evidenceFile = join(root, ".scratch", "ticket", "SIGO-1", "evidence.md");
    assert.equal(existsSync(evidenceFile), true);
    assert.match(readFileSync(evidenceFile, "utf8"), /## Acceptance Evidence SIGO-1/);
    assert.match(readFileSync(evidenceFile, "utf8"), /- \[ \] Works on main →/);
    const worktrees = runGit(["worktree", "list", "--porcelain"])
      .split("\n")
      .filter((line) => line.startsWith("worktree "));
    assert.equal(worktrees.length, 1);

    // Rerunning start --on-main is idempotent.
    const rerunOut = [];
    assert.equal(
      main(["start", "SIGO-1", "--on-main"], {
        cwd: root,
        tracker,
        out: (text) => rerunOut.push(text),
        err: () => {},
      }),
      0,
    );
    assert.equal(rerunOut.join("").trim(), root);
    assert.equal(tracker.writes.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("start --on-main rejects non-main branches with exit code 1 without writing tracker or evidence", () => {
  const { root, runGit } = initTempRepo();
  try {
    runGit(["switch", "-q", "-c", "feat/sigo-1"]);
    const tracker = createFakeTracker([VALID_ISSUE]);
    const out = [];
    const err = [];
    const code = main(["start", "SIGO-1", "--on-main"], {
      cwd: root,
      tracker,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
    });
    assert.equal(code, 1);
    assert.equal(out.join(""), "");
    assert.match(err.join(""), /--on-main requires main \(current branch: feat\/sigo-1\)/);
    assert.deepEqual(tracker.writes, []);
    assert.equal(existsSync(join(root, ".scratch", "ticket", "SIGO-1", "evidence.md")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("start --on-main rejects unmet preconditions (missing label, missing criteria, open blocker)", () => {
  const { root } = initTempRepo();
  try {
    const cases = [
      {
        name: "missing ready-for-agent label",
        issues: [{ ...VALID_ISSUE, labels: [] }],
        expected: /Missing ready-for-agent label/,
      },
      {
        name: "missing acceptance criteria",
        issues: [{ ...VALID_ISSUE, description: "## What to build\n\nNo checkboxes here.\n" }],
        expected: /no `- \[ \]` acceptance criteria/,
      },
      {
        name: "unmet blocker",
        issues: [
          {
            ...VALID_ISSUE,
            description:
              "## Acceptance Criteria\n\n- [ ] Works on main\n\n## Blocked by\n\n- SIGO-2\n",
          },
          { ...VALID_ISSUE, id: "uuid-2", identifier: "SIGO-2", number: 2, status: "in_progress" },
        ],
        expected: /Blocked by SIGO-2 \(in_progress\)/,
      },
    ];
    for (const item of cases) {
      const tracker = createFakeTracker(item.issues);
      const err = [];
      const code = main(["start", "SIGO-1", "--on-main"], {
        cwd: root,
        tracker,
        out: () => {},
        err: (text) => err.push(text),
      });
      assert.equal(code, 1, item.name);
      assert.match(err.join(""), item.expected, item.name);
      assert.deepEqual(tracker.writes, [], item.name);
      assert.equal(
        existsSync(join(root, ".scratch", "ticket", "SIGO-1", "evidence.md")),
        false,
        item.name,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tickets started with --on-main can close --in-review, close, and audit on main; non-on-main tickets cannot close on main", () => {
  const { root, runGit } = initTempRepo();
  try {
    const tracker = createFakeTracker([VALID_ISSUE]);

    // Before start --on-main, closing directly on main is rejected.
    const blockedErr = [];
    assert.equal(
      main(["close", "SIGO-1", "--in-review"], {
        cwd: root,
        tracker,
        out: () => {},
        err: (text) => blockedErr.push(text),
      }),
      1,
    );
    assert.match(blockedErr.join(""), /Run close on the ticket branch, not on main/);

    // Start on main, commit work, and verify rerun of start --on-main preserves original base SHA.
    assert.equal(
      main(["start", "SIGO-1", "--on-main"], { cwd: root, tracker, out: () => {}, err: () => {} }),
      0,
    );
    writeFileSync(join(root, "work.txt"), "done\n");
    runGit(["add", "work.txt"]);
    runGit(["commit", "-q", "-m", "feat(tooling): ship on main (SIGO-1)"]);

    assert.equal(
      main(["start", "SIGO-1", "--on-main"], { cwd: root, tracker, out: () => {}, err: () => {} }),
      0,
    );

    const evidenceFile = join(root, ".scratch", "ticket", "SIGO-1", "evidence.md");
    writeFileSync(
      evidenceFile,
      readFileSync(evidenceFile, "utf8")
        .replace("`<command>` → <actual output summary>", "`pnpm check` → passed")
        .replace("[ ] Works on main →", "[x] Works on main → verified on main"),
    );

    // Quick check proof enables close --in-review on main.
    assert.equal(runQuickCheck(root, { held: false, run: () => 0 }), 0);
    const reviewOut = [];
    const reviewErr = [];
    assert.equal(
      main(["close", "SIGO-1", "--in-review"], {
        cwd: root,
        tracker,
        out: (text) => reviewOut.push(text),
        err: (text) => reviewErr.push(text),
      }),
      0,
      reviewErr.join("") + reviewOut.join(""),
    );
    assert.equal(tracker.issues.get("SIGO-1").status, "in_review");
    assert.match(reviewOut.join(""), /SIGO-1 → in_review/);
    assert.match(reviewOut.join(""), /✓ Commits: \w+ feat\(tooling\): ship on main \(SIGO-1\)/);

    // Standalone audit on main also locates commits since start base.
    const auditOut = [];
    assert.equal(
      main(["audit", "SIGO-1"], {
        cwd: root,
        tracker,
        out: (text) => auditOut.push(text),
        err: () => {},
      }),
      0,
    );
    assert.match(auditOut.join(""), /✓ Commits: \w+ feat\(tooling\): ship on main \(SIGO-1\)/);

    // Full check proof enables final done close on main as well.
    assert.equal(runCheck(root, { run: () => 0 }), 0);
    const doneOut = [];
    assert.equal(
      main(["close", "SIGO-1"], {
        cwd: root,
        tracker,
        out: (text) => doneOut.push(text),
        err: () => {},
      }),
      0,
    );
    assert.equal(tracker.issues.get("SIGO-1").status, "done");
    assert.match(doneOut.join(""), /Closing audit passed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
