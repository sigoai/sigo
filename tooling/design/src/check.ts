import { readBoardSource, type BoardSource } from "./board-source.ts";
import { readBoards } from "./boards.ts";
import { canvasStylesheetsCurrent, canvasStylesheetsRecorded } from "./canvas-stylesheets.ts";
import { DOCS_CHECKS } from "./check/docs-checks.ts";
import { LITERAL_CHECKS } from "./check/literal-checks.ts";
import { MANIFEST_CHECKS } from "./check/manifest-checks.ts";
import { ANSWER_CHECKS, WORD_CHECKS } from "./check/state-checks.ts";
import {
  type CheckDesignOptions,
  type DesignCheck,
  type DesignContext,
  type DesignProblem,
} from "./check/types.ts";
import { componentSpecs } from "./component-specs.ts";
import { EMPTY_RECORD, readConformanceRecord } from "./conformance-status.ts";
import { readManifest } from "./manifest.ts";
import { boardsRender } from "./render-check.ts";

export type {
  CheckDesignOptions,
  DesignCheck,
  DesignContext,
  DesignLevel,
  DesignProblem,
} from "./check/types.ts";

/** All design:check checks, run in order. To add a new check, only change this list. */
export const DESIGN_CHECKS: DesignCheck[] = [
  ...MANIFEST_CHECKS,
  ...DOCS_CHECKS,
  ...LITERAL_CHECKS,
  boardsRender,
  ...ANSWER_CHECKS,
  ...WORD_CHECKS,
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
