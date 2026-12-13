// Shared design:check contract: the context read once per run, one check's shape, and problem levels.
import type { BoardSource } from "../board-source.ts";
import type { Board } from "../boards.ts";
import type { ConformanceRecord } from "../conformance-status.ts";
import type { Manifest } from "../manifest.ts";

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

export function isSelected(boardName: string, selectedBoards?: ReadonlySet<string>): boolean {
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
