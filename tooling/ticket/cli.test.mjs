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

import { test, vi } from "vitest";

import { runCheck } from "../check/check.mjs";
import { runQuickCheck } from "../check/quick-check.mjs";
import { main as harnessMain } from "../harness/cli.mjs";
import { main, parseArgs } from "./cli.mjs";
import { evidenceTemplate } from "./evidence.mjs";
import { criteriaOf } from "./issue.mjs";
import { stateFile } from "./pipeline/state.mjs";

// Git subprocess tests (on-main start, commit, close, audit) can exceed 5s under parallel load.
vi.setConfig({ testTimeout: 30_000 });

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
  assert.deepEqual(
    parseArgs([
      "close",
      "SIGO-1",
      "--attachment",
      ".scratch/ticket/SIGO-1/shot.png",
      "--attachment",
      ".scratch/ticket/SIGO-1/probe.txt",
    ]).attachments,
    [".scratch/ticket/SIGO-1/shot.png", ".scratch/ticket/SIGO-1/probe.txt"],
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
    ["close", "SIGO-1", "--attachment"],
    ["start", "SIGO-1", "--attachment", "outside.png"],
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

test("show --summary prints a compact ticket overview with status, stage, labels, and criteria", () => {
  const lines = [];
  const tracker = {
    get: (id) => ({
      identifier: id,
      title: "Compact summary",
      status: "todo",
      stage: 2,
      labels: [{ name: "feat" }, { name: "ready-for-agent" }],
      description: "## Acceptance criteria\n- [x] Done item\n- [ ] Open item\n",
    }),
  };
  assert.equal(
    main(["show", "SIGO-596", "--summary"], { tracker, out: (text) => lines.push(text) }),
    0,
  );
  assert.equal(
    lines.join(""),
    [
      "SIGO-596 [status=todo stage=2 labels=feat,ready-for-agent] Compact summary",
      "Acceptance criteria:",
      "- [x] Done item",
      "- [ ] Open item",
      "",
    ].join("\n"),
  );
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

test("start populates Verification Plan and Unverified entries from injected harness status and degrades gracefully on errors", () => {
  const { root } = initTempRepo();
  try {
    const tracker = createFakeTracker([VALID_ISSUE]);
    const harnessStatus = {
      capabilities: {
        gui: {
          available: false,
          detail: "No DISPLAY set",
          remedy: "xvfb-run -a env SIGO_TEST_DESKTOP=1 pnpm test:e2e --project=desktop",
        },
        hc: { available: true, detail: "hc 0.1.23", remedy: null },
        devCore: { available: false, detail: "not running", remedy: "pnpm dev --dev-core" },
        multica: { available: true, detail: "Authenticated", remedy: null },
        playwright: { available: true, detail: "Chromium installed", remedy: null },
      },
    };
    const err = [];
    const code = main(["start", "SIGO-1", "--on-main"], {
      cwd: root,
      tracker,
      harnessStatus,
      out: () => {},
      err: (text) => err.push(text),
    });
    assert.equal(code, 0, err.join(""));
    const evidence = readFileSync(
      join(root, ".scratch", "ticket", "SIGO-1", "evidence.md"),
      "utf8",
    );
    assert.match(evidence, /- Verification Plan:/);
    assert.match(
      evidence,
      /Available: Real-core \(hc\), Multica tracker \(multica\), Web \/ Browser E2E \(playwright\)/,
    );
    assert.match(
      evidence,
      /Desktop GUI \(gui\): remedy: `xvfb-run -a env SIGO_TEST_DESKTOP=1 pnpm test:e2e --project=desktop`/,
    );
    assert.match(
      evidence,
      /- Unverified:\n {2}- Desktop GUI \(gui\): unavailable at start \(remedy: `xvfb-run -a env SIGO_TEST_DESKTOP=1 pnpm test:e2e --project=desktop`\)/,
    );

    // Graceful degradation when harness status probe throws.
    const tracker2 = createFakeTracker([
      { ...VALID_ISSUE, id: "uuid-2", identifier: "SIGO-2", number: 2 },
    ]);
    const err2 = [];
    const code2 = main(["start", "SIGO-2", "--on-main"], {
      cwd: root,
      tracker: tracker2,
      harnessStatus: () => {
        throw new Error("harness probe crashed");
      },
      out: () => {},
      err: (text) => err2.push(text),
    });
    assert.equal(code2, 0, err2.join(""));
    assert.match(err2.join(""), /Harness status unavailable/);
    const evidence2 = readFileSync(
      join(root, ".scratch", "ticket", "SIGO-2", "evidence.md"),
      "utf8",
    );
    assert.doesNotMatch(evidence2, /- Verification Plan:/);
    assert.match(evidence2, /- Unverified:\n {2}None/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("start queries tooling/harness/cli.mjs status --json automatically when present in checkout", () => {
  const { root, runGit } = initTempRepo();
  try {
    mkdirSync(join(root, "tooling", "harness"), { recursive: true });
    writeFileSync(
      join(root, "tooling", "harness", "cli.mjs"),
      `process.stdout.write(JSON.stringify({ capabilities: { gui: { available: false, detail: "headless", remedy: "xvfb-run -a env SIGO_TEST_DESKTOP=1 pnpm test:e2e --project=desktop" }, playwright: { available: true, detail: "ok", remedy: null } } }));\n`,
    );
    runGit(["add", "tooling/harness/cli.mjs"]);
    runGit(["commit", "-q", "-m", "chore: add harness stub"]);

    const tracker = createFakeTracker([VALID_ISSUE]);
    const err = [];
    const code = main(["start", "SIGO-1", "--on-main"], {
      cwd: root,
      tracker,
      out: () => {},
      err: (text) => err.push(text),
    });
    assert.equal(code, 0, err.join(""));
    const evidence = readFileSync(
      join(root, ".scratch", "ticket", "SIGO-1", "evidence.md"),
      "utf8",
    );
    assert.match(evidence, /- Verification Plan:/);
    assert.match(evidence, /Available: Web \/ Browser E2E \(playwright\)/);
    assert.match(
      evidence,
      /Desktop GUI \(gui\): remedy: `xvfb-run -a env SIGO_TEST_DESKTOP=1 pnpm test:e2e --project=desktop`/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("end-to-end ship-ticket lifecycle wires harness status --json through start --on-main to close --in-review", async () => {
  const { root, runGit } = initTempRepo();
  try {
    // 1. Run real harness status --json entrypoint with deterministic injected probes.
    const harnessChunks = [];
    const harnessCode = await harnessMain(["status", "--json"], {
      probes: {
        gui: () => ({
          available: false,
          detail: "No DISPLAY or WAYLAND_DISPLAY set",
          remedy: "xvfb-run -a env SIGO_TEST_DESKTOP=1 pnpm test:e2e --project=desktop",
        }),
        hc: () => ({ available: true, detail: "hc 0.1.23", remedy: null }),
        devCore: () => ({
          available: false,
          detail: "Shared dev core is not running",
          remedy: "pnpm dev --dev-core",
        }),
        multica: () => ({
          available: true,
          detail: "Authenticated (workspace sigo)",
          remedy: null,
        }),
        playwright: () => ({ available: true, detail: "Chromium installed", remedy: null }),
      },
      out: (text) => harnessChunks.push(text),
      err: () => {},
    });
    assert.equal(harnessCode, 0);
    const harnessStatus = JSON.parse(harnessChunks.join(""));

    // 2. Start ticket on main with harness status -> moves to in_progress and writes Verification Plan.
    const issue = {
      ...VALID_ISSUE,
      description:
        "## Acceptance Criteria\n\n- [ ] Core flow passes automated tests\n- [ ] Desktop GUI verified\n\n## Blocked by\n\nNone\n",
    };
    const tracker = createFakeTracker([issue]);
    const startErr = [];
    assert.equal(
      main(["start", "SIGO-1", "--on-main"], {
        cwd: root,
        tracker,
        harnessStatus,
        out: () => {},
        err: (text) => startErr.push(text),
      }),
      0,
      startErr.join(""),
    );
    assert.equal(tracker.issues.get("SIGO-1").status, "in_progress");

    // 3. Implement change and commit with (SIGO-1).
    writeFileSync(join(root, "feature.txt"), "ship-ticket flow\n");
    runGit(["add", "feature.txt"]);
    runGit(["commit", "-q", "-m", "feat(tooling): complete ship-ticket flow (SIGO-1)"]);

    // 4. Fill evidence keeping the pre-populated Verification Plan and Unverified items + remedies.
    const evidenceFile = join(root, ".scratch", "ticket", "SIGO-1", "evidence.md");
    const filled = readFileSync(evidenceFile, "utf8")
      .replace(
        "`<command>` → <actual output summary>",
        "`pnpm check:affected` → passed\n  - `pnpm check` → passed",
      )
      .replace(
        "[ ] Core flow passes automated tests →",
        "[x] Core flow passes automated tests → vitest passed",
      )
      .replace(
        "[ ] Desktop GUI verified →",
        "[ ] Desktop GUI verified → GUI unavailable (remedy: `xvfb-run -a env SIGO_TEST_DESKTOP=1 pnpm test:e2e --project=desktop`)",
      );
    writeFileSync(evidenceFile, filled);

    // 5. Validate evidence format via CLI.
    assert.equal(
      main(["evidence", "SIGO-1"], { cwd: root, tracker, out: () => {}, err: () => {} }),
      0,
    );

    // 6. Record quick check proof and close --in-review.
    assert.equal(runQuickCheck(root, { held: false, run: () => 0 }), 0);
    const closeOut = [];
    const closeErr = [];
    assert.equal(
      main(["close", "SIGO-1", "--in-review"], {
        cwd: root,
        tracker,
        out: (text) => closeOut.push(text),
        err: (text) => closeErr.push(text),
      }),
      0,
      closeErr.join("") + closeOut.join(""),
    );

    assert.equal(tracker.issues.get("SIGO-1").status, "in_review");
    assert.match(
      tracker.issues.get("SIGO-1").description,
      /- \[x\] Core flow passes automated tests\n- \[ \] Desktop GUI verified/,
    );
    const postedComment = tracker.comments("SIGO-1")[0].content;
    assert.match(postedComment, /- Verification Plan:/);
    assert.match(
      postedComment,
      /Available: Real-core \(hc\), Multica tracker \(multica\), Web \/ Browser E2E \(playwright\)/,
    );
    assert.match(
      postedComment,
      /- Unverified:\n {2}- Desktop GUI \(gui\): unavailable at start \(remedy: `xvfb-run -a env SIGO_TEST_DESKTOP=1 pnpm test:e2e --project=desktop`\)\n {2}- Shared dev core \(devCore\): unavailable at start \(remedy: `pnpm dev --dev-core`\)/,
    );
    assert.match(closeOut.join(""), /Closing audit passed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
