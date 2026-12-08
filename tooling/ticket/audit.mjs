// Read-only single-ticket audit: commits, working tree, background processes, checkboxes,
// evidence comment, tracker status, and transitional artifact ownership.
// Each ✗ item includes a concrete follow-up instruction.
import { hasEvidenceHeading, itemsOf, numbersOf, sectionOf } from "./evidence.mjs";
import { listPaths } from "./git.mjs";
import { partialDeviationRefs } from "./issue.mjs";

const KEY = /\bSIGO-\d+\b/g;

/**
 * Evaluates a ticket according to its current status: `done` requires all checkboxes checked;
 * `in_review` / `blocked` allow unchecked boxes with a warning; `blocked` does not require commits or quality gate.
 * `commits` are pre-filtered by the caller (parent tickets include child ticket IDs).
 * `leftovers` are lingering processes in this worktree (see processes.mjs); omit to skip the check.
 * @param {{id: string, issue: {status: string, description: string},
 *   comments: {content: string, created_at: string}[], commits: {sha: string, subject: string}[],
 *   dirty: string[], siblings: string[], leftovers?: {pid: number}[]}} input
 */
export function auditTicket({ id, issue, comments, commits, dirty, siblings, leftovers }) {
  const checks = [];
  const ok = (label, detail = "") => checks.push({ level: "ok", label, detail });
  const warn = (label, detail) => checks.push({ level: "warn", label, detail });
  const fail = (label, detail, fix) => checks.push({ level: "fail", label, detail, fix });

  const blocked = issue.status === "blocked";
  const own = commits;
  if (own.length > 0) {
    ok("Commits", own.map((commit) => `${commit.sha} ${commit.subject}`).join("; "));
  } else if (blocked) {
    warn("Commits", "blocked: no commits yet for this ticket");
  } else {
    fail(
      "Commits",
      `No commit in main..HEAD mentions ${id}`,
      `Commit this ticket's changes following the commit skill with (${id}) in the subject; do not push.`,
    );
  }

  if (dirty.length === 0) ok("Working tree", "clean");
  else {
    fail(
      "Working tree",
      listPaths(dirty),
      `Uncommitted files remain in working tree: ${listPaths(dirty)}. Commit files belonging to this ticket or delete debug artifacts, then report back.`,
    );
  }

  if (leftovers?.length === 0) ok("Background processes", "none");
  else if (leftovers) {
    const pids = leftovers.map((row) => row.pid).join(", ");
    fail(
      "Background processes",
      `PID ${pids}`,
      `Verify ownership of PID(s) (${pids}), stop only lingering processes started by this session, and re-run audit.`,
    );
  }

  // Pick the latest evidence comment (supports both English and legacy Chinese headings).
  const evidence = comments
    .filter((comment) => hasEvidenceHeading(comment.content, id))
    .reduce(
      (latest, comment) => (!latest || comment.created_at > latest.created_at ? comment : latest),
      undefined,
    );
  const deviations = sectionOf(evidence?.content ?? "", "Deviations");

  const description = issue.description ?? "";
  const open = description.split("\n").filter((line) => /^\s*- \[ \]/.test(line));
  const partial = partialDeviationRefs(description);
  const listed = numbersOf(deviations);
  const orphan = partial.filter((number) => !listed.has(number));
  if (orphan.length > 0) {
    fail(
      "Checkboxes",
      `Partial checkbox references missing deviation(s) ${orphan.join(",")} in evidence`,
      `Add numbered explanation(s) for deviation(s) ${orphan.join(", ")} under "Deviations" in evidence, or fix the checkbox reference.`,
    );
  } else if (open.length > 0 && (blocked || issue.status === "in_review")) {
    warn(
      "Checkboxes",
      `${open.length} unchecked (${issue.status}): list remaining verification items in the report`,
    );
  } else if (open.length > 0) {
    fail(
      "Checkboxes",
      `${open.length} unchecked`,
      "Acceptance criteria still have `- [ ]`: mark verified items `[x]` and partial items `[~]` with (deviation N) in evidence, then re-run close; use `close --in-review` or `--blocked` if unverified.",
    );
  } else {
    ok(
      "Checkboxes",
      partial.length > 0 ? `all checked (partial: ${partial.join(",")})` : "all checked",
    );
  }

  if (!evidence) {
    fail(
      "Evidence",
      'No "Acceptance Evidence" comment found',
      `Post an evidence comment titled "## Acceptance Evidence ${id}" covering Commits, Quality gate, Commands & Results, Acceptance Criteria, Deviations, Transitional Artifacts, and Unverified.`,
    );
  } else {
    const missing = ["Deviations", "Transitional Artifacts", "Unverified"].filter(
      (name) => sectionOf(evidence.content, name) === null,
    );
    const shas =
      (blocked && own.length === 0) ||
      own.some((commit) => evidence.content.includes(commit.sha.slice(0, 7)));
    const gate = (blocked && own.length === 0) || /pnpm check/.test(evidence.content);
    if (missing.length > 0 || !shas || !gate) {
      const gaps = [
        ...missing.map((name) => `missing "${name}" section`),
        ...(shas ? [] : ["missing ticket commit sha"]),
        ...(gate ? [] : ["missing pnpm check result"]),
      ];
      fail(
        "Evidence",
        gaps.join("; "),
        `Evidence comment is ${gaps.join(", ")}; post a complete evidence comment.`,
      );
    } else {
      ok("Evidence", evidence.created_at);
    }
  }

  const carry = itemsOf(sectionOf(evidence?.content ?? "", "Transitional Artifacts")).map(
    (text) => ({
      text,
      to: [...text.matchAll(KEY)].map((match) => match[0]).filter((key) => key !== id),
    }),
  );
  const homeless = carry.filter((item) => !item.to.some((key) => siblings.includes(key)));
  if (homeless.length > 0) {
    fail(
      "Transitional artifacts",
      homeless.map((item) => item.text).join("; "),
      'Each transitional artifact must specify "removed by SIGO-x", where SIGO-x is a downstream sibling ticket under the same parent; otherwise remove the artifact now.',
    );
  } else if (carry.length > 0) {
    ok(
      "Transitional artifacts",
      carry.map((item) => `${item.to.join(",")} ← ${item.text}`).join("; "),
    );
  }

  if (issue.status === "done") ok("Status", "done");
  else if (issue.status === "in_review") {
    warn("Status", "in_review: list remaining manual verification items in the report");
  } else if (blocked) {
    warn("Status", "blocked: document what is blocking and who owns unblocking in the report");
  } else {
    fail(
      "Status",
      issue.status,
      "Advance ticket status once verification and evidence are complete: `done` when fully verified, `in_review` for manual review, or `blocked` when blocked externally (always with --no-start).",
    );
  }

  return { checks, carry, deviations: itemsOf(deviations) };
}

const MARK = { ok: "✓", warn: "⚠", fail: "✗" };

/** Renders an audit result to text; exit code 1 when any check failed. */
export function formatAudit(result) {
  const out = result.checks.map(
    (check) => `${MARK[check.level]} ${check.label}${check.detail ? `: ${check.detail}` : ""}`,
  );
  const fixes = result.checks.filter((check) => check.level === "fail");
  if (fixes.length > 0) {
    out.push("", "Follow-up:", ...fixes.map((check, index) => `${index + 1}. ${check.fix}`));
  }
  if (result.deviations.length > 0) {
    out.push(
      "",
      "Deviations (decide disposition for each):",
      ...result.deviations.map((line) => `- ${line}`),
    );
  }
  if (result.carry.length > 0) {
    out.push(
      "",
      "Transitional artifacts (hand off to downstream tickets):",
      ...result.carry.map((item) => `- ${item.to.join(",")}: ${item.text}`),
    );
  }
  return { text: `${out.join("\n")}\n`, exitCode: fixes.length > 0 ? 1 : 0 };
}
