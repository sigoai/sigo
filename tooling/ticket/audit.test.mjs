import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { test } from "vitest";

import { auditTicket, formatAudit } from "./audit.mjs";
import { sectionOf } from "./evidence.mjs";

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

const englishEvidence = `## Acceptance Evidence SIGO-901

- Commits: \`a1b2c3d\` (\`feat: x (SIGO-901)\`)
- Quality gate: \`pnpm check\` → passed
- Deviations:
  1. Verified on simulator only
- Transitional Artifacts:
  - \`.pnpmfile.cjs\` compatibility workaround, removed by SIGO-903
- Unverified:
  - Physical device
`;

const legacyChineseEvidence = `## 验收证据 SIGO-901

- 提交：\`a1b2c3d\`（\`feat: x (SIGO-901)\`）
- 质量门：\`pnpm check\` → 通过
- 偏差：
  1. 只验到模拟器
- 过渡物：
  - \`.pnpmfile.cjs\` 给 typescript-eslint 用 TS 6，由 SIGO-903 删除
- 未验证：
  - 真机
`;

function input(overrides = {}) {
  return {
    id: "SIGO-901",
    issue: {
      status: "done",
      description:
        "## Acceptance Criteria\n\n- [x] Runs cleanly\n- [x] Physical device (partial: see deviation 1)\n",
    },
    comments: [{ created_at: "2026-11-24T10:00:00Z", content: englishEvidence }],
    commits: [{ sha: "a1b2c3d", subject: "feat: x (SIGO-901)" }],
    dirty: [],
    siblings: ["SIGO-901", "SIGO-902", "SIGO-903"],
    ...overrides,
  };
}

const levels = (result) =>
  Object.fromEntries(result.checks.map((check) => [check.label, check.level]));

test("complete English close passes all checks and extracts deviations & transitional artifacts", () => {
  const result = auditTicket(input());
  assert.deepEqual(levels(result), {
    Commits: "ok",
    "Working tree": "ok",
    Checkboxes: "ok",
    Evidence: "ok",
    "Transitional artifacts": "ok",
    Status: "ok",
  });
  assert.deepEqual(result.deviations, ["Verified on simulator only"]);
  assert.deepEqual(result.carry[0].to, ["SIGO-903"]);
});

test("legacy Chinese ticket description and evidence comment pass audit", () => {
  const result = auditTicket(
    input({
      issue: {
        status: "done",
        description: "## 验收\n\n- [x] 能跑\n- [x] 真机（部分：见偏差 1）\n",
      },
      comments: [{ created_at: "2026-11-24T10:00:00Z", content: legacyChineseEvidence }],
    }),
  );
  assert.deepEqual(levels(result), {
    Commits: "ok",
    "Working tree": "ok",
    Checkboxes: "ok",
    Evidence: "ok",
    "Transitional artifacts": "ok",
    Status: "ok",
  });
  assert.deepEqual(result.deviations, ["只验到模拟器"]);
  assert.deepEqual(result.carry[0].to, ["SIGO-903"]);
});

test("missing commits, dirty tree, unchecked boxes, and unadvanced status fail with follow-up steps", () => {
  const result = auditTicket(
    input({
      commits: [],
      dirty: ["apps/web/src/x.ts"],
      issue: { status: "in_progress", description: "- [ ] Runs cleanly" },
    }),
  );
  const failed = result.checks.filter((check) => check.level === "fail");
  assert.deepEqual(
    failed.map((check) => check.label),
    ["Commits", "Working tree", "Checkboxes", "Evidence", "Status"],
  );
  assert.ok(failed.every((check) => check.fix.length > 0));
});

test("partial checkbox must match a deviation number in evidence (both English and Chinese)", () => {
  const enResult = auditTicket(
    input({
      issue: { status: "done", description: "- [x] Physical device (partial: see deviation 2)" },
    }),
  );
  assert.equal(levels(enResult).Checkboxes, "fail");

  const zhResult = auditTicket(
    input({
      issue: { status: "done", description: "- [x] 真机（部分：见偏差 2）" },
      comments: [{ created_at: "2026-11-24T10:00:00Z", content: legacyChineseEvidence }],
    }),
  );
  assert.equal(levels(zhResult).Checkboxes, "fail");
});

test("in_review status produces a warning rather than failure", () => {
  assert.equal(
    levels(auditTicket(input({ issue: { ...input().issue, status: "in_review" } }))).Status,
    "warn",
  );
});

test("transitional artifact without a sibling child ticket target fails", () => {
  const content = englishEvidence.replace("removed by SIGO-903", "remove later");
  assert.equal(
    levels(auditTicket(input({ comments: [{ created_at: "x", content }] })))[
      "Transitional artifacts"
    ],
    "fail",
  );
});

test("evidence missing required sections, commit sha, or pnpm check fails; picks latest comment", () => {
  const stale = {
    created_at: "2026-11-24T09:00:00Z",
    content: "## Acceptance Evidence SIGO-901\n- Deviations:\n  None",
  };
  assert.equal(levels(auditTicket(input({ comments: [stale] }))).Evidence, "fail");
  assert.equal(
    levels(auditTicket(input({ comments: [stale, input().comments[0]] }))).Evidence,
    "ok",
  );
});

test("sectionOf supports both English and legacy Chinese headers, inline values, and indented lines", () => {
  assert.deepEqual(
    sectionOf("- Unverified: None\n- Deviations:\n  1. a\n  2. b\n- Other", "Deviations"),
    ["1. a", "2. b"],
  );
  assert.deepEqual(sectionOf("- 未验证：无\n- 偏差：\n  1. a\n  2. b\n- 其他", "Deviations"), [
    "1. a",
    "2. b",
  ]);
  assert.deepEqual(sectionOf("- 未验证：无", "Unverified"), ["无"]);
  assert.deepEqual(sectionOf("- Unverified: None", "未验证"), ["None"]);
  assert.equal(sectionOf("- Deviations: x", "Transitional Artifacts"), null);
});

test("legacy Multica snapshot SIGO-53: parses Chinese comment and flags missing Transitional Artifacts section", () => {
  const result = auditTicket({
    id: "SIGO-53",
    issue: fixture("SIGO-53.issue.json"),
    comments: fixture("SIGO-53.comments.json"),
    commits: [
      { sha: "2c33693c", subject: "build: add oxfmt format gate and drop prettier (SIGO-53)" },
    ],
    dirty: [],
    siblings: ["SIGO-53", "SIGO-54"],
  });
  assert.deepEqual(levels(result), {
    Commits: "ok",
    "Working tree": "ok",
    Checkboxes: "ok",
    Evidence: "fail",
    Status: "ok",
  });
  assert.match(
    result.checks.find((check) => check.label === "Evidence").detail,
    /missing "Transitional Artifacts" section/,
  );
});

test("formatAudit renders numbered follow-up items and returns exit code 1 on failure", () => {
  const report = formatAudit(auditTicket(input({ commits: [] })));
  assert.equal(report.exitCode, 1);
  assert.match(report.text, /✗ Commits/);
  assert.match(report.text, /Follow-up:\n1\. /);
  assert.equal(formatAudit(auditTicket(input())).exitCode, 0);
});

test("background processes: flags leftover PIDs in current worktree without leaking command arguments", () => {
  const clean = auditTicket(input({ leftovers: [] }));
  assert.equal(levels(clean)["Background processes"], "ok");
  assert.equal(levels(auditTicket(input()))["Background processes"], undefined);

  const fakeToken = "fake-runner-registration-token";
  const result = auditTicket(
    input({ leftovers: [{ pid: 20, command: `node --token ${fakeToken}` }] }),
  );
  assert.equal(levels(result)["Background processes"], "fail");
  const { text, exitCode } = formatAudit(result);
  assert.equal(exitCode, 1);
  assert.match(text, /Background processes: PID 20/);
  assert.equal(text.includes(fakeToken), false);
  assert.match(text, /Verify ownership of PID\(s\) \(20\)/);
});
