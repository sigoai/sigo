import assert from "node:assert/strict";

import { test } from "vitest";

import { buildPlan } from "./plan.mjs";

function issue(
  identifier,
  status,
  { description = "## Blocked by\nNone", labels = ["ready-for-agent"] } = {},
) {
  return {
    identifier,
    number: Number(identifier.split("-")[1]),
    status,
    status_category: status,
    description,
    labels: labels.map((name) => ({ name })),
  };
}

function verdict(plan, identifier) {
  return plan.rows.find((row) => row.identifier === identifier)?.verdict;
}

test("stage barrier releases next stage once prior stage finishes; in_review counts as satisfied", () => {
  const plan = buildPlan({
    stages: [
      { stage: 1, issues: [issue("SIGO-101", "in_review")] },
      { stage: 2, issues: [issue("SIGO-102", "todo")] },
    ],
    unstaged: [],
  });

  assert.equal(verdict(plan, "SIGO-101"), "review");
  assert.equal(verdict(plan, "SIGO-102"), "ready");
});

test("stage barrier holds next stage while an earlier stage ticket is blocked", () => {
  const plan = buildPlan({
    stages: [
      { stage: 1, issues: [issue("SIGO-201", "blocked")] },
      { stage: 2, issues: [issue("SIGO-202", "todo")] },
    ],
    unstaged: [],
  });

  assert.equal(verdict(plan, "SIGO-201"), "blocked");
  assert.equal(verdict(plan, "SIGO-202"), "waiting");
  assert.match(plan.rows[1].notes, /earlier stage/i);
});

test("review verdict counts partial and unverified criteria for both English and legacy Chinese tickets", () => {
  const plan = buildPlan({
    stages: [
      {
        stage: 1,
        issues: [
          issue("SIGO-201", "in_review", {
            description:
              "- [x] Verified\n- [x] Partial (partial: see deviation 1)\n- [ ] Unverified",
          }),
          issue("SIGO-202", "in_review", {
            description: "- [x] 已验\n- [x] 部分（部分：见偏差 1）\n- [ ] 未验",
          }),
        ],
      },
    ],
    unstaged: [],
  });
  assert.match(plan.rows[0].notes, /partial 1, unverified 1/);
  assert.match(plan.rows[1].notes, /partial 1, unverified 1/);
});

test("in-stage blocker waits for unfinished sibling ticket (English and legacy Chinese headings)", () => {
  const plan = buildPlan({
    stages: [
      {
        stage: 1,
        issues: [
          issue("SIGO-301", "todo"),
          issue("SIGO-302", "todo", {
            description: "## 阻塞于\nSIGO-301 完成后开工。",
          }),
          issue("SIGO-303", "todo", {
            description: "## Blocked by\n- SIGO-301",
          }),
        ],
      },
    ],
    unstaged: [],
  });

  assert.equal(verdict(plan, "SIGO-301"), "ready");
  assert.equal(verdict(plan, "SIGO-302"), "waiting");
  assert.equal(verdict(plan, "SIGO-303"), "waiting");
  assert.match(plan.rows[1].notes, /SIGO-301/);
  assert.match(plan.rows[2].notes, /SIGO-301/);
});

test("external dependency waits unless explicitly cleared via --resolved", () => {
  const data = {
    stages: [
      {
        stage: 1,
        issues: [issue("SIGO-401", "todo", { description: "## Blocked by\nSIGO-99." })],
      },
    ],
    unstaged: [],
  };

  assert.equal(verdict(buildPlan(data), "SIGO-401"), "waiting");
  assert.equal(verdict(buildPlan(data, { resolved: ["SIGO-99"] }), "SIGO-401"), "ready");
});

test("unstaged tickets and untriaged tickets sort deterministically by ticket number", () => {
  const plan = buildPlan({
    total: 3,
    stages: [],
    unstaged: [
      issue("SIGO-503", "todo", { labels: [] }),
      issue("SIGO-501", "todo"),
      issue("SIGO-502", "todo", { description: "## 阻塞于\nSIGO-501。" }),
    ],
  });

  assert.deepEqual(
    plan.rows.map((row) => row.identifier),
    ["SIGO-501", "SIGO-502", "SIGO-503"],
  );
  assert.equal(verdict(plan, "SIGO-501"), "ready");
  assert.equal(verdict(plan, "SIGO-502"), "waiting");
  assert.equal(verdict(plan, "SIGO-503"), "triage");
});

test("skipped ticket lifts stage barrier but still blocks tickets explicitly blocked by it", () => {
  const plan = buildPlan(
    {
      stages: [
        { stage: 1, issues: [issue("SIGO-601", "done"), issue("SIGO-602", "todo")] },
        {
          stage: 2,
          issues: [
            issue("SIGO-603", "todo"),
            issue("SIGO-604", "todo", { description: "## Blocked by\nSIGO-602 findings." }),
          ],
        },
      ],
      unstaged: [],
    },
    { skipped: ["SIGO-602"] },
  );

  assert.equal(verdict(plan, "SIGO-603"), "ready");
  assert.equal(verdict(plan, "SIGO-604"), "waiting");
  assert.match(plan.rows[3].notes, /SIGO-602/);
});
