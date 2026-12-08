import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { test } from "vitest";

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
