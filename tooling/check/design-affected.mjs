// Design-specific parts of `pnpm check:affected`: the board-lead hint (SIGO-572) and the report-only conformance
// step (SIGO-576). check-affected.mjs only orchestrates them.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { readBoards } from "../design/src/boards.ts";
import {
  describeConformanceResult,
  summarizeConformance,
} from "../design/src/conformance-format.ts";
import { computeStatuses } from "../design/src/conformance-status.ts";
import { MANIFEST_PATH, readManifest } from "../design/src/manifest.ts";
import { runCapturedCommand, stripAnsi } from "./diagnostic-runner.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SIGO_DESIGN_CLI = join(REPO_ROOT, "tooling/design/src/cli.ts");

const BOARD_LEAD_RULE = "design/board-lead";
const CONFORMANCE_RULE = "design/conformance";

const pairKey = (file, board) => `${file}\0${board}`;
const boardFileOf = (board) => `docs/design/${board}.dc.html`;
const componentFile = (entry) => entry.target.component?.split("#", 1)[0];

/** Manifest records validated with the design manifest schema; an invalid manifest is reported by design:check, so hints and conformance stay silent. */
function readManifestEntries(cwd) {
  const read = readManifest(cwd);
  return read.ok ? read.manifest.entries : [];
}

function readManifestTargets(entries) {
  return entries.flatMap((entry) => {
    const file = componentFile(entry);
    return file
      ? [{ file, board: entry.board, excepted: (entry.exceptions ?? []).length > 0 }]
      : [];
  });
}

/**
 * Lists UI code files that are manifest implementation targets and changed without their design board
 * (`docs/design/<Board>.dc.html`) in the same change set. A file whose record for that board registers an explicit
 * exception is known to differ from the board and stays silent; legacy deviations do not silence it. Non-blocking hint only.
 */
export function detectBoardLead(cwd, files) {
  const changed = new Set(files);
  const targets = readManifestTargets(readManifestEntries(cwd));
  const excepted = new Set(
    targets.filter((target) => target.excepted).map(({ file, board }) => pairKey(file, board)),
  );
  const seen = new Set();
  const hints = [];
  for (const { file, board } of targets) {
    const boardFile = boardFileOf(board);
    if (!changed.has(file) || changed.has(boardFile)) continue;
    const key = pairKey(file, board);
    if (seen.has(key) || excepted.has(key)) continue;
    seen.add(key);
    hints.push({ file, board: boardFile });
  }
  return hints.sort((a, b) => a.file.localeCompare(b.file) || a.board.localeCompare(b.board));
}

/**
 * Boards to run `design:conformance` on: affected boards (or every board when the design impact is global) plus boards
 * whose implementation target changed, limited to boards with a manifest record that has both an implementation target
 * and a fixture (the only records conformance compares).
 */
export function detectConformanceBoards(cwd, files, design) {
  const entries = readManifestEntries(cwd);
  const eligible = new Set(
    entries
      .filter(
        (entry) =>
          entry.fixture !== undefined &&
          (entry.target.component !== undefined || entry.target.route !== undefined),
      )
      .map((entry) => entry.board),
  );
  if (eligible.size === 0) return [];
  const changed = new Set(files);
  const affected = new Set(design.mode === "all" ? eligible : design.boards);
  for (const { file, board } of readManifestTargets(entries)) {
    if (changed.has(file)) affected.add(board);
  }
  return [...affected].filter((board) => eligible.has(board)).sort((a, b) => a.localeCompare(b));
}

export function formatBoardLeadHints(hints) {
  return hints
    .map(
      ({ file, board }) =>
        `${file}:1 ${BOARD_LEAD_RULE} UI code changed without its design board ${board}; update the board first or register an explicit exception in ${MANIFEST_PATH} (hint, non-blocking)\n`,
    )
    .join("");
}

// Report-only: runs after the gating steps and never changes the exit code (SIGO-576).
function buildConformanceStep(cwd, boards, rootScripts) {
  const localCli = join(cwd, "tooling/design/src/cli.ts");
  if (existsSync(localCli)) {
    return { command: process.execPath, args: [localCli, "conformance", "--json", ...boards] };
  }
  if (rootScripts["design:conformance"]) {
    return {
      command: "pnpm",
      args: ["run", "--silent", "design:conformance", "--json", ...boards],
    };
  }
  return {
    command: process.execPath,
    args: [SIGO_DESIGN_CLI, "conformance", "--json", "--root", cwd, ...boards],
  };
}

function firstLine(text) {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? "no output"
  );
}

/** Runs `design:conformance --json` and returns `{ report }` or `{ skipped: reason }`. */
function runConformanceStep(cwd, step) {
  const result = runCapturedCommand(step.command, step.args, { cwd });
  if (result.status !== 0)
    return { skipped: firstLine(stripAnsi(result.stderr || result.combined)) };
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch (error) {
    // Only a malformed report is expected here; anything else is a bug worth surfacing.
    if (!(error instanceof SyntaxError)) throw error;
    return { skipped: "design:conformance did not print a JSON report" };
  }
  return Array.isArray(report?.results)
    ? { report }
    : { skipped: "design:conformance did not print a JSON report" };
}

function formatConformanceResult(result) {
  const { verdict, detail } = describeConformanceResult(result);
  return `${boardFileOf(result.board)}:1 ${CONFORMANCE_RULE} ${result.file} [${result.fixture}] ${verdict}: ${detail}\n`;
}

/**
 * Report lines for the unified output. When no state could be compared (no browser, no Gallery build, no screenshot
 * source), the whole check is reported as skipped with the distinct reasons.
 */
function formatConformance(boards, outcome) {
  const scope = boards.length <= 3 ? boards.join(", ") : `${boards.length} boards`;
  if ("skipped" in outcome) {
    return `${CONFORMANCE_RULE} skipped for ${scope}: ${outcome.skipped} (report-only)\n`;
  }
  const { report } = outcome;
  const { summary } = report;
  if (summary.total === 0) return "";
  const compared = summary.pass + summary["over-threshold"];
  if (compared === 0 && summary["missing-implementation"] > 0) {
    const reasons = [
      ...new Set(
        report.results
          .filter((result) => result.status === "missing-implementation")
          .map((result) => result.reason ?? "unknown reason"),
      ),
    ];
    return `${CONFORMANCE_RULE} skipped for ${scope}: no state could be compared (${reasons.join("; ")}) (report-only)\n`;
  }
  return `${report.results.map(formatConformanceResult).join("")}${CONFORMANCE_RULE}: ${summarizeConformance(summary)}; report ${report.out}/report.json (report-only)\n`;
}

/**
 * Board-lead hints whose implementation is shown to match its board by this run: every manifest record of the hint's
 * (file, board) pair is `implemented` under the SIGO-575 status rule (`computeStatuses`) applied to the run's compared
 * outcomes. The committed record (`conformance-results.json`) is not used: it predates the change being checked.
 */
function hintsSilencedByConformance(cwd, hints, outcome) {
  if (hints.length === 0 || !("report" in outcome)) return new Set();
  const read = readManifest(cwd);
  if (!read.ok) return new Set();
  const results = outcome.report.results.flatMap((result) =>
    result.status === "pass" || result.status === "over-threshold"
      ? [{ board: result.board, file: result.file, fixture: result.fixture, status: result.status }]
      : [],
  );
  const statuses = computeStatuses(readBoards(cwd).boards, read.manifest, { version: 1, results });
  const silenced = new Set();
  for (const hint of hints) {
    const indexes = read.manifest.entries.flatMap((entry, index) =>
      boardFileOf(entry.board) === hint.board && componentFile(entry) === hint.file ? [index] : [],
    );
    if (
      indexes.length > 0 &&
      indexes.every((index) => statuses.get(index)?.status === "implemented")
    ) {
      silenced.add(pairKey(hint.file, hint.board));
    }
  }
  return silenced;
}

/**
 * The design report printed with the check:affected result: board-lead hints, plus conformance lines when boards are
 * eligible. Conformance runs only after the gating steps passed and never changes the exit code; a passing run silences
 * the hints it covers.
 */
export function designReport(cwd, { boardLead, conformanceBoards, rootScripts, gatesPassed }) {
  if (conformanceBoards.length === 0) return formatBoardLeadHints(boardLead);
  const outcome = gatesPassed
    ? runConformanceStep(cwd, buildConformanceStep(cwd, conformanceBoards, rootScripts))
    : { skipped: "check:affected failed before the conformance check" };
  const silenced = hintsSilencedByConformance(cwd, boardLead, outcome);
  const hints = boardLead.filter(({ file, board }) => !silenced.has(pairKey(file, board)));
  return `${formatBoardLeadHints(hints)}${formatConformance(conformanceBoards, outcome)}`;
}
