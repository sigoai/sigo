// Pure read-only planning helpers: consumes `multica issue children <PARENT> --output json`
// and computes execution order by stage and ticket blockers. No filesystem or tracker I/O.
//
// Input shape:
//   {stages: [{stage, total, done, issues}], total, unstaged: [issue]}
// Each issue must include identifier, number, status, description, and labels.
//
// Verdicts: done / review / blocked / triage / waiting / ready.
// Stage is a sequential barrier; within a stage, tickets sort by number. Unstaged tickets sort last.
// `skipped` tickets lift the stage barrier, while tickets explicitly blocked by them still wait.
import { AGENT_LABEL, blockersOf, criteriaOf, labelsOf, SATISFIED } from "../issue.mjs";

function numberOf(issue) {
  return issue.number;
}

function normalize(data) {
  if (!Array.isArray(data?.stages) || !Array.isArray(data?.unstaged)) {
    throw new Error(
      "Input is not multica issue children JSON: expected stages and unstaged arrays",
    );
  }
  const out = [];
  for (const group of data.stages) {
    for (const issue of group.issues) {
      out.push({ ...issue, stage: group.stage });
    }
  }
  for (const issue of data.unstaged) {
    out.push({ ...issue, stage: null });
  }
  return out;
}

function groupsOf(issues) {
  const stages = [...new Set(issues.map((issue) => issue.stage).filter((stage) => stage != null))];
  stages.sort((left, right) => left - right);
  const groups = stages.map((stage) => ({
    stage,
    issues: issues
      .filter((issue) => issue.stage === stage)
      .sort((a, b) => numberOf(a) - numberOf(b)),
  }));
  const unstaged = issues
    .filter((issue) => issue.stage == null)
    .sort((left, right) => numberOf(left) - numberOf(right));
  if (unstaged.length > 0) groups.push({ stage: null, issues: unstaged });
  return groups;
}

function satisfied(issue) {
  return SATISFIED.has(issue.status);
}

export function buildPlan(data, options = {}) {
  const resolved = new Set(options.resolved ?? []);
  const skipped = new Set(options.skipped ?? []);
  const issues = normalize(data);
  if (issues.length === 0) {
    throw new Error("No child tickets found: verify input came from multica issue children");
  }

  const byId = new Map(issues.map((issue) => [issue.identifier, issue]));
  const rows = [];
  let earlierSatisfied = true;

  for (const group of groupsOf(issues)) {
    for (const issue of group.issues) {
      const blockers = blockersOf(issue);
      const internal = blockers.filter((key) => byId.has(key));
      const external = blockers.filter((key) => !byId.has(key) && !resolved.has(key));
      const unmet = internal.filter((key) => !satisfied(byId.get(key)));
      const notes = [];

      let verdict;
      if (issue.status === "done" || issue.status === "cancelled") {
        verdict = "done";
      } else if (issue.status === "in_review") {
        verdict = "review";
        const criteria = criteriaOf(issue.description);
        const partial = criteria.filter((item) => item.deviation).length;
        const open = criteria.filter((item) => !item.checked && !item.deviation).length;
        notes.push(`awaiting manual verification (partial ${partial}, unverified ${open})`);
      } else if (issue.status === "blocked") {
        verdict = "blocked";
        notes.push("status is blocked; unblock first");
      } else if (!labelsOf(issue).includes(AGENT_LABEL)) {
        verdict = "triage";
        notes.push("missing ready-for-agent; triage first");
      } else if (!earlierSatisfied) {
        verdict = "waiting";
        notes.push("waiting on earlier stage");
      } else if (unmet.length > 0) {
        verdict = "waiting";
        notes.push(`waiting on ${unmet.join(",")}`);
      } else if (external.length > 0) {
        verdict = "waiting";
        notes.push(`external dependency ${external.join(",")}; verify and pass --resolved`);
      } else {
        verdict = "ready";
      }

      rows.push({
        identifier: issue.identifier,
        stage: group.stage,
        status: issue.status,
        verdict,
        notes: notes.join("; "),
      });
    }
    earlierSatisfied &&= group.issues.every(
      (issue) => satisfied(issue) || skipped.has(issue.identifier),
    );
  }

  const counts = rows.reduce((sum, row) => {
    sum[row.verdict] = (sum[row.verdict] ?? 0) + 1;
    return sum;
  }, {});
  const next = rows.find((row) => row.verdict === "ready")?.identifier ?? null;
  return { rows, counts, next };
}
