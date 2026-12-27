// Pure evidence helpers: templates, bilingual section parsing, validation, and comment rendering.
//
// Implementers only write judgments: Commands & Results, Acceptance Criteria, Deviations,
// Transitional Artifacts, and Unverified. Machine facts (commits, branch, quality gate) are
// filled automatically by `close` from git and check records.

import { z } from "zod";

import { CAPABILITY_NAMES } from "../harness/probes.mjs";
import { duplicateCriteria } from "./issue.mjs";

const KEY = /\bSIGO-\d+\b/g;

const CAPABILITY_LABELS = {
  gui: "Desktop GUI (gui)",
  hc: "Real-core (hc)",
  devCore: "Shared dev core (devCore)",
  multica: "Multica tracker (multica)",
  playwright: "Web / Browser E2E (playwright)",
  canvasSync: "Canvas sync (canvasSync)",
  designRender: "Design render (designRender)",
  rust: "Rust toolchain (rust)",
};

const capabilityStatusSchema = z.object({
  available: z.boolean(),
  detail: z.string().optional(),
  remedy: z.string().nullable().optional(),
});

const harnessStatusSchema = z.object({
  capabilities: z.record(z.string(), capabilityStatusSchema),
});

/** Validates a `pnpm harness status --json` payload; returns null on invalid input. */
export function parseHarnessStatus(value) {
  const parsed = harnessStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function summarizeHarnessStatus(harnessStatus) {
  const parsed = parseHarnessStatus(harnessStatus);
  if (!parsed) return null;
  const entries = parsed.capabilities;
  const names = [
    ...CAPABILITY_NAMES.filter((name) => Object.hasOwn(entries, name)),
    ...Object.keys(entries).filter((name) => !CAPABILITY_NAMES.includes(name)),
  ];
  const available = [];
  const unavailable = [];
  for (const name of names) {
    const status = entries[name];
    if (!status) continue;
    const label = CAPABILITY_LABELS[name] ?? name;
    if (status.available) {
      available.push(label);
    } else {
      const remedy =
        typeof status.remedy === "string" && status.remedy.trim() ? status.remedy.trim() : null;
      unavailable.push({ label, remedy });
    }
  }
  return { available, unavailable };
}

/** Canonical English section names; parsers also accept legacy Chinese aliases. */
export const SECTIONS = [
  "Commands & Results",
  "Acceptance Criteria",
  "Deviations",
  "Transitional Artifacts",
  "Unverified",
];

const SECTION_GROUPS = [
  ["Commands & Results", "命令与结果"],
  ["Acceptance Criteria", "验收对照"],
  ["Deviations", "偏差"],
  ["Transitional Artifacts", "过渡物"],
  ["Unverified", "未验证"],
];

const SECTION_ALIASES = new Map(
  SECTION_GROUPS.flatMap((group) => group.map((alias) => [alias.toLowerCase(), group])),
);

const ROW = /^- \[([ xX~])\] (.*)$/;
const PLACEHOLDER = /<command>|<actual output summary>|<命令>|<实际输出摘要>/i;
const ARROW = " → ";
const DEVIATION_REF = /[（(](?:deviation|偏差)\s*(\d+)[）)]/i;
const EMPTY_MARKER = /^(?:none|无)[。.]?$/i;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function headingOf(id) {
  return `## Acceptance Evidence ${id}`;
}

export function legacyHeadingOf(id) {
  return `## 验收证据 ${id}`;
}

export function isEvidenceHeading(line, id) {
  const trimmed = String(line ?? "").trim();
  return trimmed === headingOf(id) || trimmed === legacyHeadingOf(id);
}

/** Matches either the English or legacy Chinese evidence heading anywhere in a comment. */
export function hasEvidenceHeading(content, id) {
  const text = String(content ?? "");
  return text.includes(`Acceptance Evidence ${id}`) || text.includes(`验收证据 ${id}`);
}

/**
 * Top-level section starting with `- Name:` or `## Name` (English or legacy Chinese alias).
 * Body consists of subsequent indented or list lines until the next top-level section.
 */
export function sectionOf(content, name) {
  const lines = String(content).split("\n");
  const aliases = SECTION_ALIASES.get(String(name).toLowerCase()) ?? [name];
  const pattern = aliases.map(escapeRegex).join("|");
  const marker = new RegExp(`^(?:[-*]\\s+|#{2,}\\s+)(?:${pattern})[：:]?(.*)$`, "i");
  const start = lines.findIndex((line) => marker.test(line));
  if (start === -1) return null;
  const inline = marker.exec(lines[start])[1].trim();
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (/^(?:[-*]\s+\S|#{1,6}\s)/.test(line)) break;
    if (line.trim()) body.push(line.trim());
  }
  return [inline, ...body].filter(Boolean);
}

/** Section entries with bullets/numbering stripped; standalone "None" or legacy Chinese empty marker is ignored. */
export function itemsOf(section) {
  return (section ?? [])
    .map((line) => line.replace(/^(?:[-*]|\d+[.)、])\s*/, "").trim())
    .filter((line) => line && !EMPTY_MARKER.test(line));
}

/** Item numbers appearing in a section (`1.`, `2)`, or `3` followed by a CJK ideographic comma). */
export function numbersOf(section) {
  return new Set(
    (section ?? []).flatMap((line) => {
      const match = /^(\d+)[.)、]/.exec(line);
      return match ? [match[1]] : [];
    }),
  );
}

function formatVerificationPlanLines(summary) {
  if (!summary) return [];
  const availableLine =
    summary.available.length > 0
      ? `  - Available: ${summary.available.join(", ")}`
      : "  - Available: None";
  const unavailableLines =
    summary.unavailable.length > 0
      ? [
          "  - Unavailable (unverified):",
          ...summary.unavailable.map((item) =>
            item.remedy
              ? `    - ${item.label}: remedy: \`${item.remedy}\``
              : `    - ${item.label}: unavailable`,
          ),
        ]
      : ["  - Unavailable (unverified): None"];
  return ["- Verification Plan:", availableLine, ...unavailableLines];
}

function formatUnverifiedLines(summary) {
  if (!summary || summary.unavailable.length === 0) return ["  None"];
  return summary.unavailable.map((item) =>
    item.remedy
      ? `  - ${item.label}: unavailable at start (remedy: \`${item.remedy}\`)`
      : `  - ${item.label}: unavailable at start`,
  );
}

/** Template generated by `start`: pre-fills Acceptance Criteria verbatim as unverified. */
export function evidenceTemplate(id, criteria, { plan = false, harnessStatus = null } = {}) {
  const rows = criteria.map((criterion) => `  - [ ] ${criterion.text}${ARROW}`);
  const summary = summarizeHarnessStatus(harnessStatus);
  return [
    headingOf(id),
    "",
    "<!-- Commits, branch, and quality gate are filled automatically by close; do not hand-write them.",
    "     Acceptance Criteria: [x] verified, [~] partially verified with (deviation N) in the result, [ ] unverified; write result and evidence path after →.",
    "     Keep the criterion text verbatim so close can check off boxes on the ticket.",
    '     Transitional Artifacts: only list temporary workarounds introduced by this ticket to be removed by a sibling child ticket (include "removed by SIGO-<n>");',
    "     removed prior workarounds or issues discovered from earlier tickets belong in Deviations. -->",
    "",
    ...(plan
      ? [
          "<!-- Verification plan at start: collector __; availability __; devices or reference images __. -->",
          "",
        ]
      : []),
    ...formatVerificationPlanLines(summary),
    "- Commands & Results:",
    "  - `<command>` → <actual output summary>",
    "- Acceptance Criteria:",
    ...rows,
    "- Deviations:",
    "  None",
    "- Transitional Artifacts:",
    "  None",
    "- Unverified:",
    ...formatUnverifiedLines(summary),
    "",
  ].join("\n");
}

/**
 * Parses acceptance criteria rows by verbatim prefix match (criterion text itself may contain →).
 * @returns {{mark: string | null, text: string | null, proof: string, raw: string}[]}
 */
function parseRows(section, criteria) {
  const texts = criteria.map((criterion) => criterion.text).sort((a, b) => b.length - a.length);
  return (section ?? []).map((line) => {
    const match = ROW.exec(line);
    if (!match) return { mark: null, text: null, proof: "", raw: line };
    const rest = match[2];
    const text = texts.find(
      (candidate) => rest === candidate || rest.startsWith(candidate + ARROW.trimEnd()),
    );
    const proof = text
      ? rest
          .slice(text.length)
          .replace(/^\s*→\s*/, "")
          .trim()
      : "";
    return { mark: match[1].toLowerCase(), text: text ?? null, proof, raw: line };
  });
}

/**
 * Validates implementer-authored evidence (supports both English and legacy Chinese sections).
 * `siblings` lists sibling child ticket IDs under the same parent (empty array if standalone).
 * When `blocked` is true, commands may be omitted and unverified rows may omit results.
 * @returns {{problems: string[], verdicts: Map<string, {mark: "x" | "~" | " ", deviation: string | null}>}}
 */
export function checkEvidence(content, { id, criteria, siblings, blocked = false }) {
  const problems = [];
  const duplicated = duplicateCriteria(criteria);
  if (duplicated.length > 0) {
    problems.push(
      `Ticket has duplicate acceptance criteria wording; update the ticket so each item is distinct: ${duplicated.join(", ")}`,
    );
  }
  const verdicts = new Map();
  const text = stripComments(content);
  const firstLine = text.split("\n").find((line) => line.trim());
  if (!isEvidenceHeading(firstLine, id)) {
    problems.push(`First line must be "${headingOf(id)}"`);
  }

  for (const name of SECTIONS) {
    if (sectionOf(text, name) === null) problems.push(`Missing "${name}" section`);
  }
  const commands = itemsOf(sectionOf(text, "Commands & Results")).filter(
    (item) => !PLACEHOLDER.test(item),
  );
  if (!blocked && PLACEHOLDER.test(text)) {
    problems.push('"Commands & Results" still contains template placeholders');
  }
  if (!blocked && commands.length === 0) {
    problems.push('"Commands & Results" has no executed commands');
  }

  const deviations = numbersOf(sectionOf(text, "Deviations"));
  const rows = parseRows(sectionOf(text, "Acceptance Criteria"), criteria);
  for (const row of rows) {
    if (row.mark === null) {
      problems.push(`Invalid acceptance criterion row format: ${row.raw}`);
      continue;
    }
    if (row.text === null) {
      problems.push(`Acceptance criterion does not match ticket wording: ${row.raw}`);
      continue;
    }
    if (verdicts.has(row.text)) {
      problems.push(`Duplicate acceptance criterion row: ${row.text}`);
      continue;
    }
    if (!row.proof && !(blocked && row.mark === " ")) {
      problems.push(`Acceptance criterion missing result: ${row.text}`);
    }
    let deviation = null;
    if (row.mark === "~") {
      deviation = DEVIATION_REF.exec(row.proof)?.[1] ?? null;
      if (!deviation) {
        problems.push(`Partial verification must include (deviation N) in result: ${row.text}`);
      } else if (!deviations.has(deviation)) {
        problems.push(`"Deviations" section does not contain item ${deviation}: ${row.text}`);
      }
    }
    verdicts.set(row.text, { mark: row.mark, deviation });
  }
  for (const criterion of criteria) {
    if (!verdicts.has(criterion.text)) {
      problems.push(`Acceptance criterion missing: ${criterion.text}`);
    }
  }

  for (const item of itemsOf(sectionOf(text, "Transitional Artifacts"))) {
    const targets = [...item.matchAll(KEY)].map((match) => match[0]);
    if (!targets.some((key) => key !== id && siblings.includes(key))) {
      problems.push(
        siblings.length === 0
          ? `Cannot leave transitional artifacts without a parent ticket; remove immediately: ${item}`
          : `Transitional artifact must name the sibling ticket that will remove it: ${item}`,
      );
    }
  }
  return { problems, verdicts };
}

/** Verbatim text of unverified acceptance criteria. */
export function unverified(verdicts) {
  return [...verdicts].filter(([, verdict]) => verdict.mark === " ").map(([text]) => text);
}

function stripComments(content) {
  return String(content).replace(/<!--[\s\S]*?-->\n?/g, "");
}

/** @param {import("../check/playwright-summary.mjs").PlaywrightSummary | undefined} summary */
export function formatPlaywrightSummary(summary, { asList = false } = {}) {
  if (!summary) return [];
  const prefix = asList ? "  - " : "";
  const itemPrefix = asList ? "    - " : "  - ";
  return [
    `${prefix}Playwright: ${summary.workers} worker(s), project retry limit ${summary.retries}.`,
    `${prefix}Passed after retry:${summary.flaky.length ? "" : " None"}`,
    ...summary.flaky.map((title) => `${itemPrefix}${title}`),
  ];
}

/**
 * Renders the ticket comment: heading + machine facts + implementer body (comments and heading stripped).
 * @param {{id: string, branch: string, commits: {sha: string, subject: string}[],
 *   check: {tree: string, durationMs: number, finishedAt: string, playwright?: import("../check/playwright-summary.mjs").PlaywrightSummary} | null, quickCheck?: boolean, deferred?: boolean, ci?: {url: string} | null}} facts
 */
export function renderEvidence(
  content,
  { id, branch, commits, check, quickCheck = false, deferred = false, ci = null },
) {
  const body = stripComments(content)
    .split("\n")
    .filter((line) => !isEvidenceHeading(line, id) && !PLACEHOLDER.test(line))
    .join("\n")
    .trim();
  const gate = check
    ? `\`pnpm check:full\` passed (tree \`${check.tree.slice(0, 10)}\`, ${Math.round(check.durationMs / 1000)}s, ${check.finishedAt})`
    : ci
      ? `CI passed for this commit (${ci.url}); \`pnpm check\` was not run locally`
      : quickCheck
        ? "`pnpm check` passed; the full suite is left to scheduled CI"
        : deferred
          ? "`pnpm check` deferred for integration review. Completion requires verification."
          : "Not run (ticket blocked externally)";
  return [
    headingOf(id),
    "",
    "- Commits:",
    ...(commits.length > 0
      ? commits.map((commit) => `  - \`${commit.sha}\` ${commit.subject}`)
      : ["  None"]),
    `- Branch: ${branch}`,
    `- Quality gate: ${gate}`,
    ...formatPlaywrightSummary(check?.playwright, { asList: true }),
    body,
    "",
  ].join("\n");
}
