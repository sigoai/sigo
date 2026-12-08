import assert from "node:assert/strict";

import { test } from "vitest";

import { auditTicket } from "./audit.mjs";
import { checkEvidence, evidenceTemplate, renderEvidence, unverified } from "./evidence.mjs";
import { criteriaOf } from "./issue.mjs";

const criteria = criteriaOf("- [ ] Runs cleanly\n- [ ] A → B connects\n- [ ] Physical device\n");
const options = { id: "SIGO-9", criteria, siblings: ["SIGO-9", "SIGO-10"] };

const filledEnglish = `## Acceptance Evidence SIGO-9

- Commands & Results:
  - \`pnpm exec vitest run x\` → 3 passed
- Acceptance Criteria:
  - [x] Runs cleanly → vitest 3 passed
  - [x] A → B connects → log .scratch/ticket/SIGO-9/ab.log
  - [~] Physical device → only tested on simulator (deviation 1)
- Deviations:
  1. No physical device available
- Transitional Artifacts:
  - Compat hook, removed by SIGO-10
- Unverified:
  None
`;

const legacyCriteria = criteriaOf("- [ ] 能跑\n- [ ] A → B 能连上\n- [ ] 真机\n");
const legacyOptions = { id: "SIGO-9", criteria: legacyCriteria, siblings: ["SIGO-9", "SIGO-10"] };

const filledLegacyChinese = `## 验收证据 SIGO-9

- 命令与结果：
  - \`pnpm exec vitest run x\` → 3 passed
- 验收对照：
  - [x] 能跑 → vitest 3 passed
  - [x] A → B 能连上 → 日志 .scratch/ticket/SIGO-9/ab.log
  - [~] 真机 → 只在模拟器上跑过（偏差 1）
- 偏差：
  1. 没有真机
- 过渡物：
  - 兼容 hook，由 SIGO-10 删除
- 未验证：
  无
`;

test("unfilled English template is rejected for placeholders and missing results", () => {
  const { problems } = checkEvidence(evidenceTemplate("SIGO-9", criteria), options);
  assert.ok(problems.includes('"Commands & Results" still contains template placeholders'));
  assert.ok(problems.includes("Acceptance criterion missing result: Runs cleanly"));
});

test("filled English evidence passes and handles → inside criterion text", () => {
  const { problems, verdicts } = checkEvidence(filledEnglish, options);
  assert.deepEqual(problems, []);
  assert.deepEqual(verdicts.get("A → B connects"), { mark: "x", deviation: null });
  assert.deepEqual(verdicts.get("Physical device"), { mark: "~", deviation: "1" });
  assert.deepEqual(unverified(verdicts), []);
});

test("legacy Chinese evidence template remains fully accepted for existing Multica tickets", () => {
  const { problems, verdicts } = checkEvidence(filledLegacyChinese, legacyOptions);
  assert.deepEqual(problems, []);
  assert.deepEqual(verdicts.get("A → B 能连上"), { mark: "x", deviation: null });
  assert.deepEqual(verdicts.get("真机"), { mark: "~", deviation: "1" });
  assert.deepEqual(unverified(verdicts), []);
});

test("mismatched text, missing rows, duplicates, and missing deviation numbers are reported", () => {
  const broken = filledEnglish
    .replace("  - [x] Runs cleanly → vitest 3 passed\n", "  - [x] Runs fast → ok\n")
    .replace("(deviation 1)", "(deviation 3)");
  const { problems } = checkEvidence(broken, options);
  assert.ok(
    problems.includes("Acceptance criterion does not match ticket wording: - [x] Runs fast → ok"),
  );
  assert.ok(problems.includes("Acceptance criterion missing: Runs cleanly"));
  assert.ok(problems.includes('"Deviations" section does not contain item 3: Physical device'));
  const twice = filledEnglish.replace(
    "- Deviations:",
    "  - [ ] Runs cleanly → skipped\n- Deviations:",
  );
  assert.ok(
    checkEvidence(twice, options).problems.includes(
      "Duplicate acceptance criterion row: Runs cleanly",
    ),
  );
});

test("transitional artifacts must reference a sibling ticket and are disallowed without a parent", () => {
  assert.deepEqual(checkEvidence(filledEnglish, { ...options, siblings: [] }).problems, [
    "Cannot leave transitional artifacts without a parent ticket; remove immediately: Compat hook, removed by SIGO-10",
  ]);
  const stray = filledEnglish.replace("removed by SIGO-10", "remove later");
  assert.deepEqual(checkEvidence(stray, options).problems, [
    "Transitional artifact must name the sibling ticket that will remove it: Compat hook, remove later",
  ]);
});

test("unverified criteria are listed separately", () => {
  const open = filledEnglish.replace(
    "[~] Physical device → only tested on simulator (deviation 1)",
    "[ ] Physical device → no device available",
  );
  assert.deepEqual(unverified(checkEvidence(open, options).verdicts), ["Physical device"]);
});

test("rendered English comment includes machine facts and passes audit", () => {
  const comment = renderEvidence(filledEnglish, {
    id: "SIGO-9",
    branch: "feat/sigo-9",
    commits: [{ sha: "a1b2c3d", subject: "feat: x (SIGO-9)" }],
    check: {
      tree: "f".repeat(40),
      durationMs: 61_000,
      finishedAt: "2026-11-25T12:00:00.000Z",
      playwright: { workers: 1, retries: 2, flaky: ["web › resize.spec.ts › resize viewport"] },
    },
  });
  assert.match(
    comment,
    /^## Acceptance Evidence SIGO-9\n\n- Commits:\n {2}- `a1b2c3d` feat: x \(SIGO-9\)$/m,
  );
  assert.match(comment, /- Quality gate: `pnpm check:full` passed \(tree `ffffffffff`, 61s/);
  assert.match(comment, /Playwright: 1 worker\(s\), project retry limit 2\./);
  assert.match(comment, /Passed after retry:\n {4}- web › resize\.spec\.ts › resize viewport/);
  assert.equal(comment.match(/## Acceptance Evidence/g).length, 1);
  const result = auditTicket({
    id: "SIGO-9",
    issue: {
      status: "done",
      description: "- [x] Runs cleanly\n- [x] Physical device (partial: see deviation 1)",
    },
    comments: [{ created_at: "x", content: comment }],
    commits: [{ sha: "a1b2c3d", subject: "feat: x (SIGO-9)" }],
    dirty: [],
    siblings: options.siblings,
  });
  assert.ok(result.checks.every((check) => check.level === "ok"));
});

test("uppercase [X] counts as verified", () => {
  const upper = filledEnglish.replace("[x] Runs cleanly", "[X] Runs cleanly");
  const { problems, verdicts } = checkEvidence(upper, options);
  assert.deepEqual(problems, []);
  assert.equal(verdicts.get("Runs cleanly").mark, "x");
});

test("duplicate acceptance criteria on ticket are flagged immediately", () => {
  const twice = criteriaOf("- [ ] Runs cleanly\n- [ ] Runs cleanly\n");
  assert.ok(
    checkEvidence(filledEnglish, { ...options, criteria: twice }).problems.includes(
      "Ticket has duplicate acceptance criteria wording; update the ticket so each item is distinct: Runs cleanly",
    ),
  );
});
