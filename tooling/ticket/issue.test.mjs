import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { test } from "vitest";

import { applyVerdicts, blockersOf, criteriaOf, parentWarnings, startProblems } from "./issue.mjs";

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

const legacyDescription = `## What to build

x

## Acceptance criteria

- [ ] 能跑
- [x] 真机能装（部分：见偏差 2）
  - [ ] 缩进的子项

## 阻塞于

SIGO-1、SIGO-2。
`;

const englishDescription = `## What to build

x

## Acceptance criteria

- [ ] Runs cleanly
- [x] Installs on device (partial: see deviation 2)
  - [ ] Indented sub-item

## Blocked by

- SIGO-1
- SIGO-2
`;

const ready = (overrides = {}) => ({
  identifier: "SIGO-9",
  status: "todo",
  labels: [{ name: "ready-for-agent" }],
  description: englishDescription,
  ...overrides,
});

test("criteriaOf parses both English and legacy Chinese partial suffixes while preserving line indices", () => {
  assert.deepEqual(criteriaOf(englishDescription), [
    { index: 6, checked: false, text: "Runs cleanly", deviation: null },
    { index: 7, checked: true, text: "Installs on device", deviation: "2" },
    { index: 8, checked: false, text: "Indented sub-item", deviation: null },
  ]);
  assert.deepEqual(criteriaOf(legacyDescription), [
    { index: 6, checked: false, text: "能跑", deviation: null },
    { index: 7, checked: true, text: "真机能装", deviation: "2" },
    { index: 8, checked: false, text: "缩进的子项", deviation: null },
  ]);
});

test("applyVerdicts writes English partial markers on both English and legacy Chinese tickets while preserving surrounding text", () => {
  const nextEn = applyVerdicts(
    englishDescription,
    new Map([
      ["Runs cleanly", { mark: "x" }],
      ["Installs on device", { mark: "~", deviation: "1" }],
      ["Indented sub-item", { mark: " " }],
    ]),
  );
  assert.match(nextEn, /^- \[x\] Runs cleanly$/m);
  assert.match(nextEn, /^- \[x\] Installs on device \(partial: see deviation 1\)$/m);
  assert.match(nextEn, /^ {2}- \[ \] Indented sub-item$/m);
  assert.equal(nextEn.replace(/- \[.\] .*/g, ""), englishDescription.replace(/- \[.\] .*/g, ""));

  const nextZh = applyVerdicts(
    legacyDescription,
    new Map([
      ["能跑", { mark: "x" }],
      ["真机能装", { mark: "~", deviation: "1" }],
      ["缩进的子项", { mark: " " }],
    ]),
  );
  assert.match(nextZh, /^- \[x\] 能跑$/m);
  assert.match(nextZh, /^- \[x\] 真机能装 \(partial: see deviation 1\)$/m);
  assert.match(nextZh, /^ {2}- \[ \] 缩进的子项$/m);
  assert.equal(nextZh.replace(/- \[.\] .*/g, ""), legacyDescription.replace(/- \[.\] .*/g, ""));
});

test("blockersOf supports both English and legacy Chinese blocker headings", () => {
  assert.deepEqual(blockersOf(ready()), ["SIGO-1", "SIGO-2"]);
  assert.deepEqual(blockersOf(ready({ description: legacyDescription })), ["SIGO-1", "SIGO-2"]);
  assert.deepEqual(blockersOf(fixture("SIGO-53.issue.json")), []);
  assert.deepEqual(
    blockersOf({ identifier: "SIGO-3", description: "## Blocked by\n\n- SIGO-4\n" }),
    ["SIGO-4"],
  );
});

test("blockersOf ignores tickets mentioned after an explicit None", () => {
  const blockers = (body) =>
    blockersOf({ identifier: "SIGO-3", description: `## Blocked by\n\n${body}\n` });
  assert.deepEqual(blockers("None. SIGO-4 depends on this ticket."), []);
  assert.deepEqual(blockers("- None (coordinate with SIGO-4)"), []);
  assert.deepEqual(blockers("\u65e0\u3002SIGO-4"), []);
  assert.deepEqual(blockers("\u65e0\uff08SIGO-4\uff09"), []);
  assert.deepEqual(blockers("SIGO-4. None of its siblings block."), ["SIGO-4"]);
  assert.deepEqual(blockers("Nonetheless SIGO-4"), ["SIGO-4"]);
});

test("startProblems reports status, label, criteria, and blocker issues in English", () => {
  const met = new Map([
    ["SIGO-1", "done"],
    ["SIGO-2", "in_review"],
  ]);
  assert.deepEqual(startProblems(ready(), met), []);
  assert.deepEqual(startProblems(ready({ status: "in_progress" }), met), []);
  assert.deepEqual(
    startProblems(
      ready({ status: "done", labels: [], description: "## 阻塞于\nSIGO-1" }),
      new Map(),
    ),
    [
      "Status is done; only backlog / todo / in_progress can be started",
      "Missing ready-for-agent label; triage first",
      "Ticket has no `- [ ]` acceptance criteria",
      "Blocked by SIGO-1 (unavailable)",
    ],
  );
});

test("parentWarnings flags missing acceptance criteria in English and stays quiet when present", () => {
  const [warning] = parentWarnings({
    identifier: "SIGO-900",
    description: "## User Stories\n\n1. As a user...\n",
  });
  assert.match(warning, /Parent ticket SIGO-900 has no `- \[ \]` acceptance criteria/);
  assert.deepEqual(
    parentWarnings({ identifier: "SIGO-900", description: "- [ ] All child tickets done\n" }),
    [],
  );
});
