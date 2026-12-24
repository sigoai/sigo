// Pure ticket-body helpers: labels, blockers, acceptance criteria parsing/checking, start preconditions.
// Does not call the tracker.

export const AGENT_LABEL = "ready-for-agent";
/** Blocker statuses considered satisfied. */
export const SATISFIED = new Set(["done", "cancelled", "in_review"]);
/** Starting statuses accepted by start; in_progress is allowed for resuming. */
export const STARTABLE = new Set(["backlog", "todo", "in_progress"]);

const KEY = /\b[A-Z][A-Z0-9]+-\d+\b/g;
const BLOCKER_HEADING = /^##\s*(?:阻塞于|直接前置能力|依赖|Blocked by)\s*$/i;
/** An explicit "None" (or the CJK equivalent U+65E0) opening the section; later ticket keys are only context. */
const NO_BLOCKERS = /^\s*(?:[-*]\s+)?(?:None\b|\u65e0(?![\p{L}\p{N}]))/iu;
const CRITERION = /^(\s*)- \[([ xX])\] (.*)$/;
// Matches both new English "(partial: see deviation N)" and its legacy Chinese equivalent.
const PARTIAL_REF_SOURCE = String.raw`\(partial:\s*see deviation\s*(\d+)\)|（部分：见偏差\s*(\d+)）`;
const PARTIAL = new RegExp(String.raw`(?:\s*(?:${PARTIAL_REF_SOURCE}))\s*$`, "i");
const PARTIAL_REFS = new RegExp(`(?:${PARTIAL_REF_SOURCE})`, "gi");

/** Deviation numbers referenced by partial-verification markers (English or legacy Chinese). */
export function partialDeviationRefs(description) {
  return [...String(description ?? "").matchAll(PARTIAL_REFS)].map((match) => match[1] ?? match[2]);
}

export function isTicketId(value) {
  return /^SIGO-\d+$/.test(String(value));
}

export function labelsOf(issue) {
  return (issue.labels ?? []).map((label) => label.name);
}

function sectionBody(description, heading) {
  const lines = String(description ?? "").split("\n");
  const start = lines.findIndex((line) => heading.test(line.trim()));
  if (start === -1) return "";
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    body.push(line);
  }
  return body.join("\n");
}

/**
 * Ticket keys referenced under the Blocked by / legacy blocker section, deduplicated and excluding self.
 * A section that opens with "None" has no blockers, even when it mentions related tickets.
 */
export function blockersOf(issue) {
  const section = sectionBody(issue.description, BLOCKER_HEADING);
  if (NO_BLOCKERS.test(section)) return [];
  const keys = [...section.matchAll(KEY)].map((match) => match[0]);
  return [...new Set(keys)].filter((key) => key !== issue.identifier);
}

/**
 * Acceptance criteria checkboxes in order of appearance.
 * `text` strips both English and legacy Chinese partial-verification suffixes for verbatim matching against evidence.
 * @returns {{index: number, checked: boolean, text: string, deviation: string | null}[]}
 */
export function criteriaOf(description) {
  return String(description ?? "")
    .split("\n")
    .flatMap((line, index) => {
      const match = CRITERION.exec(line);
      if (!match) return [];
      const partial = PARTIAL.exec(match[3]);
      return [
        {
          index,
          checked: match[2] !== " ",
          text: match[3].replace(PARTIAL, "").trim(),
          deviation: partial ? (partial[1] ?? partial[2] ?? null) : null,
        },
      ];
    });
}

/** Duplicate criterion wording (evidence matches by verbatim text, so duplicates are ambiguous). */
export function duplicateCriteria(criteria) {
  const seen = new Set();
  const duplicated = new Set();
  for (const { text } of criteria) {
    if (seen.has(text)) duplicated.add(text);
    seen.add(text);
  }
  return [...duplicated];
}

/**
 * Writes evidence verdicts back into acceptance checkboxes.
 * `verdicts` is keyed by verbatim text: `x` verified, `~` partially verified (with deviation number), ` ` unverified.
 * All other content in the description is preserved verbatim.
 * @param {string} description
 * @param {Map<string, {mark: "x" | "~" | " ", deviation?: string | null}>} verdicts
 */
export function applyVerdicts(description, verdicts) {
  const lines = description.split("\n");
  for (const criterion of criteriaOf(description)) {
    const verdict = verdicts.get(criterion.text);
    if (!verdict) continue;
    const indent = CRITERION.exec(lines[criterion.index])[1];
    lines[criterion.index] =
      verdict.mark === "~"
        ? `${indent}- [x] ${criterion.text} (partial: see deviation ${verdict.deviation})`
        : `${indent}- [${verdict.mark}] ${criterion.text}`;
  }
  return lines.join("\n");
}

/**
 * Parent-ticket closing precondition: start / close require `- [ ]` acceptance criteria.
 * Flagged during planning so the checklist can be confirmed early rather than discovered at close time.
 * @returns {string[]} warning lines; empty array means the parent ticket is closable
 */
export function parentWarnings(issue) {
  if (criteriaOf(issue.description).length > 0) return [];
  return [
    `⚠ Parent ticket ${issue.identifier} has no \`- [ ]\` acceptance criteria; start / close will reject at closing: draft the checklist at the confirmation gate and write it to the ticket once confirmed.`,
  ];
}

/**
 * Start preconditions. `blockerStatuses`: blocker key -> tracker status (undefined if unreadable).
 * @returns {string[]} reasons the ticket cannot start; empty array means ready to start
 */
export function startProblems(issue, blockerStatuses) {
  const problems = [];
  if (!STARTABLE.has(issue.status)) {
    problems.push(`Status is ${issue.status}; only backlog / todo / in_progress can be started`);
  }
  if (!labelsOf(issue).includes(AGENT_LABEL)) {
    problems.push(`Missing ${AGENT_LABEL} label; triage first`);
  }
  const criteria = criteriaOf(issue.description);
  if (criteria.length === 0) problems.push("Ticket has no `- [ ]` acceptance criteria");
  const duplicated = duplicateCriteria(criteria);
  if (duplicated.length > 0) {
    problems.push(
      `Duplicate acceptance criteria wording; update the ticket first: ${duplicated.join(", ")}`,
    );
  }
  for (const key of blockersOf(issue)) {
    const status = blockerStatuses.get(key);
    if (!SATISFIED.has(status)) problems.push(`Blocked by ${key} (${status ?? "unavailable"})`);
  }
  return problems;
}
