import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readBoardSource, type BoardSource } from "./board-source.ts";
import { readBoards, type Board } from "./boards.ts";
import { canvasStylesheetsCurrent, canvasStylesheetsRecorded } from "./canvas-stylesheets.ts";
import { componentSpecs } from "./component-specs.ts";
import {
  CONFORMANCE_RECORD_PATH,
  EMPTY_RECORD,
  computeStatuses,
  readConformanceRecord,
  staleResults,
  type ConformanceRecord,
} from "./conformance-status.ts";
import { exceptionProblems } from "./exceptions.ts";
import { hasExport } from "./exports.ts";
import { listAppFiles } from "./files.ts";
import { parseFixture, readFixtureSources, validateFixture } from "./fixtures.ts";
import {
  GENERATED_SECTIONS,
  README_PATH,
  markers,
  readSection,
  renderSections,
} from "./generate.ts";
import {
  LITERAL_BASELINE_PATH,
  countLiteralColors,
  findLiteralColors,
  readLiteralBaseline,
} from "./literal-colors.ts";
import { checksRadii, findLiteralRadii } from "./literal-radii.ts";
import { readManifest, stateValues, type Manifest } from "./manifest.ts";
import { boardsRender } from "./render-check.ts";
import { EXPORT_DIR, specPath } from "./shots.ts";
import { recordedHash, renderBoardSpec } from "./spec.ts";

/** Repo inputs read by a check; undefined when manifest validation fails, and checks that depend on it are skipped. */
export type DesignContext = {
  root: string;
  boards: Board[];
  /** When set, board-scoped checks only inspect boards in this set; global checks still see all `boards`. */
  selectedBoards?: ReadonlySet<string>;
  manifest: Manifest | undefined;
  /** Recorded conformance results; empty when the record is missing or unreadable (the latter is its own problem). */
  conformance: ConformanceRecord;
  /** Parsed board source; within one check run each board is read and parsed only once. */
  boardSource: (board: Board) => BoardSource;
};

export type CheckDesignOptions = {
  boardNames?: readonly string[];
};

function isSelected(boardName: string, selectedBoards?: ReadonlySet<string>): boolean {
  return selectedBoards === undefined || selectedBoards.has(boardName);
}

/**
 * error fails design:check; warning only reports, and also fails under `--strict`.
 * Only things that cannot be fixed offline (stylesheets in the canvas not re-uploaded) use warning.
 */
export type DesignLevel = "error" | "warning";

export type DesignProblem = { check: string; message: string; level: DesignLevel };

/**
 * One design:check check. New checks (export hashes, literal colors in boards, etc.) implement this interface and are appended to
 * `DESIGN_CHECKS`; the CLI, the unit-test entry `checkDesign`, and `pnpm check` pick them up automatically.
 */
export type DesignCheck = {
  name: string;
  level?: DesignLevel;
  run: (context: DesignContext) => string[];
};

const boardsReadable: DesignCheck = {
  name: "boards",
  run: ({ root }) => readBoards(root).problems,
};

const manifestSchema: DesignCheck = {
  name: "manifest-schema",
  run: ({ root }) => {
    const read = readManifest(root);
    return read.ok ? [] : read.problems;
  },
};

/** Every board has a record; every value of every state attribute is covered by some record; records do not reference missing boards or values. */
const boardCoverage: DesignCheck = {
  name: "coverage",
  run: ({ boards, selectedBoards, manifest }) => {
    if (!manifest) return [];
    const problems: string[] = [];
    const byName = new Map(boards.map((board) => [board.name, board]));
    const seen = new Set<string>();
    manifest.entries.forEach((entry, index) => {
      if (!isSelected(entry.board, selectedBoards)) return;
      const at = `entries[${index}] (${entry.board} · ${entry.platform})`;
      const board = byName.get(entry.board);
      if (!board) {
        problems.push(`${at}: board ${entry.board}.dc.html does not exist`);
        return;
      }
      const axes = new Map(board.axes.map((axis) => [axis.name, axis.options]));
      for (const [axis, value] of Object.entries(entry.state)) {
        const options = axes.get(axis);
        if (!options) {
          problems.push(
            `${at}: state.${axis} is not a state attribute of the board (options: ${[...axes.keys()].join(", ") || "none"})`,
          );
          continue;
        }
        for (const option of stateValues(value)) {
          if (!options.includes(option)) {
            problems.push(
              `${at}: state.${axis}=${option} is not a value of the board (${options.join(" / ")})`,
            );
          }
        }
      }
      const key = JSON.stringify([
        entry.board,
        entry.platform,
        Object.entries(entry.state).toSorted(([a], [b]) => a.localeCompare(b)),
      ]);
      if (seen.has(key))
        problems.push(`${at}: duplicates an earlier record (same board, platform, state)`);
      seen.add(key);
    });
    for (const board of boards) {
      if (!isSelected(board.name, selectedBoards)) continue;
      const entries = manifest.entries.filter((entry) => entry.board === board.name);
      if (entries.length === 0) {
        problems.push(`board ${board.file} has no record in the manifest`);
        continue;
      }
      for (const axis of board.axes) {
        const covered = new Set(
          entries.flatMap((entry) => {
            const value = entry.state[axis.name];
            return value === undefined ? [] : stateValues(value);
          }),
        );
        const missing = axis.options.filter((option) => !covered.has(option));
        if (missing.length > 0) {
          problems.push(
            `board ${board.file} state ${axis.name}=${missing.join(" / ")} has no record in the manifest`,
          );
        }
      }
    }
    return problems;
  },
};

/**
 * Statuses with recorded conformance results are computed, never hand-edited; the record only holds results that still
 * match a compared manifest state. Both are fixed offline by `pnpm design:generate`.
 */
const computedStatuses: DesignCheck = {
  name: "status",
  run: ({ root, boards, manifest, conformance }) => {
    const read = readConformanceRecord(root);
    if (!read.ok) return read.problems;
    if (!manifest) return [];
    const problems: string[] = [];
    for (const [index, computed] of computeStatuses(boards, manifest, conformance)) {
      const entry = manifest.entries[index]!;
      if (entry.legacyDeviations !== undefined) {
        problems.push(
          `entries[${index}] (${entry.board} · ${entry.platform}): legacyDeviations are superseded by its conformance results (${computed.pass}/${computed.states} passing); run pnpm design:generate to drop them (register a gap the implementation cannot close as an exception)`,
        );
      }
      if (entry.status === computed.status) continue;
      problems.push(
        `entries[${index}] (${entry.board} · ${entry.platform}): status is ${entry.status}, but its conformance results (${computed.pass}/${computed.states} passing) compute ${computed.status}; run pnpm design:generate (status is not hand-maintained once results exist)`,
      );
    }
    for (const result of staleResults(boards, manifest, conformance)) {
      problems.push(
        `${CONFORMANCE_RECORD_PATH} result ${result.board}/${result.file} [${result.fixture}] matches no compared manifest state (state, fixture, or exception changed); run pnpm design:generate to drop it`,
      );
    }
    return problems;
  },
};

/** Every exception names an existing board state inside its record's own state (the reason itself is required by the schema). */
const exceptionsValid: DesignCheck = {
  name: "exceptions",
  run: ({ boards, selectedBoards, manifest }) => {
    if (!manifest) return [];
    const byName = new Map(boards.map((board) => [board.name, board]));
    return manifest.entries.flatMap((entry, index) => {
      const board = byName.get(entry.board);
      // A record on a missing board is already reported by the coverage check.
      if (!board || !isSelected(entry.board, selectedBoards)) return [];
      return exceptionProblems(board, entry).map(
        (problem) => `entries[${index}] (${entry.board} · ${entry.platform}) ${problem}`,
      );
    });
  },
};

/** Records marked implemented or partial must point to a real component export or route; not-started records may omit them. */
const targetsExist: DesignCheck = {
  name: "targets",
  run: ({ root, selectedBoards, manifest }) => {
    if (!manifest) return [];
    const problems: string[] = [];
    let appSources: string[] | undefined;
    manifest.entries.forEach((entry, index) => {
      if (!isSelected(entry.board, selectedBoards)) return;
      const at = `entries[${index}] (${entry.board} · ${entry.platform})`;
      const { component, route } = entry.target;
      if (entry.status !== "not-started" && !component && !route) {
        problems.push(`${at}: status is ${entry.status}, target must set component or route`);
      }
      if (component) {
        const [path = "", name = ""] = component.split("#");
        const file = join(root, path);
        if (!existsSync(file)) {
          problems.push(`${at}: component file ${path} does not exist`);
        } else {
          const source = readFileSync(file, "utf8");
          if (!hasExport(source, name)) {
            problems.push(`${at}: ${path} does not export ${name}`);
          }
        }
      }
      if (route) {
        // A route counts as existing when its literal appears in some app source.
        appSources ??= listAppFiles(
          root,
          (name) => /\.(?:ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name),
        ).map((file) => readFileSync(join(root, file), "utf8"));
        const literal = new RegExp(
          String.raw`["'\`]${route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`,
        );
        if (!appSources.some((source) => literal.test(source))) {
          problems.push(`${at}: route ${route} does not appear in any apps/*/src source`);
        }
      }
    });
    return problems;
  },
};

/**
 * implemented / partial must point to a real source of implementation screenshots (Gallery page, Playwright case, or a skill that needs a live check);
 * not-started must not set one, which prevents pointing at implementations that do not exist yet.
 */
const fixturesExist: DesignCheck = {
  name: "fixtures",
  run: ({ root, selectedBoards, manifest }) => {
    if (!manifest) return [];
    const problems: string[] = [];
    let sources: ReturnType<typeof readFixtureSources> | undefined;
    manifest.entries.forEach((entry, index) => {
      if (!isSelected(entry.board, selectedBoards)) return;
      const at = `entries[${index}] (${entry.board} · ${entry.platform})`;
      if (entry.status === "not-started") {
        if (entry.fixture !== undefined) {
          problems.push(
            `${at}: status is not-started, fixture must not be set (${entry.fixture}); point it at the implementation once it exists`,
          );
        }
        return;
      }
      if (entry.fixture === undefined) {
        problems.push(
          `${at}: status is ${entry.status}, fixture must point to an implementation screenshot source (gallery: / mobile-gallery: / e2e: / manual:)`,
        );
        return;
      }
      const parsed = parseFixture(entry.fixture);
      if (!parsed.ok) {
        problems.push(`${at}: ${parsed.problem} (got ${entry.fixture})`);
        return;
      }
      sources ??= readFixtureSources(root);
      for (const problem of validateFixture(root, parsed.target, sources)) {
        problems.push(`${at}: ${problem}`);
      }
    });
    return problems;
  },
};

/** Compare with table alignment whitespace removed; alignment is left to oxfmt, but any content change is still caught. */
function normalize(markdown: string): string {
  return markdown
    .trim()
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("|")) return trimmed;
      return trimmed
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim().replace(/^:?-+:?$/, "-"))
        .join("|");
    })
    .filter((line) => line !== "")
    .join("\n");
}

const readmeInSync: DesignCheck = {
  name: "readme",
  run: ({ root, boards, manifest, conformance }) => {
    if (!manifest) return [];
    const path = join(root, README_PATH);
    if (!existsSync(path)) return [`Missing ${README_PATH}`];
    const readme = readFileSync(path, "utf8");
    const expected = renderSections(boards, manifest, conformance);
    return GENERATED_SECTIONS.flatMap((section) => {
      const actual = readSection(readme, section);
      const { start, end } = markers(section);
      if (actual === undefined)
        return [`${README_PATH} is missing generated block ${start} … ${end}`];
      const body = actual.replace(/<!--[\s\S]*?-->/g, "");
      return normalize(body) === normalize(expected[section])
        ? []
        : [
            `${README_PATH} section ${section} is out of sync with the manifest; run pnpm design:generate (do not edit by hand)`,
          ];
    });
  },
};

const GENERATE_HINT = "run pnpm design:generate to re-export";

/** Every board has a spec.md; the recorded source hash equals the board's current hash; the content equals the result generated from the current source and manifest. */
const specsInSync: DesignCheck = {
  name: "exports",
  run: ({ root, boards, selectedBoards, manifest, boardSource }) => {
    const problems: string[] = [];
    for (const board of boards) {
      if (!isSelected(board.name, selectedBoards)) continue;
      const path = join(root, specPath(board.name));
      if (!existsSync(path)) {
        problems.push(`Missing ${specPath(board.name)}, ${GENERATE_HINT}`);
        continue;
      }
      const spec = readFileSync(path, "utf8");
      const source = boardSource(board);
      const recorded = recordedHash(spec);
      if (recorded !== source.hash) {
        problems.push(
          `${specPath(board.name)} records source hash ${recorded ?? "(missing)"}, which does not match the current ${source.hash} of ${board.file}: the board changed without re-exporting; ${GENERATE_HINT}`,
        );
      } else if (manifest && spec !== renderBoardSpec(board, source, manifest.entries)) {
        problems.push(
          `${specPath(board.name)} does not match the result generated from the board source or manifest (hand-edited, or the manifest changed); ${GENERATE_HINT} (do not edit by hand)`,
        );
      }
    }
    const names = new Set(boards.map((board) => board.name));
    const dir = join(root, EXPORT_DIR);
    if (existsSync(dir)) {
      for (const file of readdirSync(dir).filter((name) => name.endsWith(".spec.md"))) {
        const name = file.slice(0, -".spec.md".length);
        if (!names.has(name))
          problems.push(`${EXPORT_DIR}/${file} has no matching board; ${GENERATE_HINT}`);
      }
    }
    return problems;
  },
};

/**
 * Boards do not contain literal colors; pre-SIGO-135 legacy occurrences are recorded in the baseline and may only decrease.
 * The "Brand" group draws the logo itself: the logo colors are fixed asset colors that do not follow light/dark themes, so this check skips it (SIGO-275).
 */
const noLiteralColors: DesignCheck = {
  name: "literal-colors",
  run: ({ root, boards, selectedBoards, boardSource }) => {
    const read = readLiteralBaseline(root);
    if (!read.ok) return read.problems;
    const problems: string[] = [];
    const names = new Set(boards.map((board) => board.name));
    for (const board of boards) {
      if (!isSelected(board.name, selectedBoards)) continue;
      if (board.group === "Brand") continue;
      const colors = findLiteralColors(boardSource(board));
      const counts = countLiteralColors(colors);
      const allowed = read.baseline.boards[board.name] ?? {};
      for (const [value, count] of Object.entries(counts)) {
        const limit = allowed[value] ?? 0;
        if (count <= limit) continue;
        const lines = colors.filter((color) => color.value === value).map((color) => color.line);
        problems.push(
          `${board.file} uses literal color ${value} (line ${lines.join(", ")}${limit > 0 ? `, baseline allows only ${limit}` : ""}): use the var(--…) generated by design-tokens`,
        );
      }
      for (const [value, limit] of Object.entries(allowed)) {
        if ((counts[value] ?? 0) < limit) {
          problems.push(
            `${board.file} literal color ${value} is down to ${counts[value] ?? 0}, but the baseline still records ${limit}: run pnpm design:baseline to tighten ${LITERAL_BASELINE_PATH}`,
          );
        }
      }
    }
    for (const board of Object.keys(read.baseline.boards)) {
      if (!names.has(board)) {
        problems.push(
          `board ${board} in ${LITERAL_BASELINE_PATH} does not exist: run pnpm design:baseline to tighten`,
        );
      }
    }
    return problems;
  },
};

/** Desktop / Web board radii are always written as `var(--radius-*)`, never as literals (decision 0056). */
const noLiteralRadii: DesignCheck = {
  name: "literal-radii",
  run: ({ boards, selectedBoards, boardSource }) => {
    const problems: string[] = [];
    for (const board of boards) {
      if (!isSelected(board.name, selectedBoards)) continue;
      const source = boardSource(board);
      if (!checksRadii(board, source)) continue;
      for (const { value, line } of findLiteralRadii(board, source)) {
        problems.push(
          `${board.file} line ${line} uses literal radius ${value}: use var(--radius-panel|card|row|inner|bubble|tile|capsule)`,
        );
      }
    }
    return problems;
  },
};

/** All design:check checks, run in order. To add a new check, only change this list. */
export const DESIGN_CHECKS: DesignCheck[] = [
  boardsReadable,
  manifestSchema,
  boardCoverage,
  exceptionsValid,
  computedStatuses,
  targetsExist,
  fixturesExist,
  readmeInSync,
  specsInSync,
  noLiteralColors,
  noLiteralRadii,
  boardsRender,
  componentSpecs,
  canvasStylesheetsRecorded,
  canvasStylesheetsCurrent,
];

export function checkDesign(
  root: string,
  checks: DesignCheck[] = DESIGN_CHECKS,
  options: CheckDesignOptions = {},
): DesignProblem[] {
  const read = readManifest(root);
  const record = readConformanceRecord(root);
  const sources = new Map<string, BoardSource>();
  const selectedBoards =
    options.boardNames && options.boardNames.length > 0 ? new Set(options.boardNames) : undefined;
  const context: DesignContext = {
    root,
    boards: readBoards(root).boards,
    ...(selectedBoards ? { selectedBoards } : {}),
    manifest: read.ok ? read.manifest : undefined,
    conformance: record.ok ? record.record : EMPTY_RECORD,
    boardSource: (board) => {
      let source = sources.get(board.file);
      if (!source) {
        source = readBoardSource(root, board.file);
        sources.set(board.file, source);
      }
      return source;
    },
  };
  return checks.flatMap((check) =>
    check.run(context).map((message) => ({
      check: check.name,
      message,
      level: check.level ?? "error",
    })),
  );
}
