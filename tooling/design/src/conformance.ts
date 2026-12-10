import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import type { Board } from "./boards.ts";
import { cropToContent, type Rect } from "./conformance-crop.ts";
import { PIXEL_TOLERANCE, compareImages, sideBySide, type ImageSize } from "./conformance-diff.ts";
import { coveringException } from "./exceptions.ts";
import { formatFixture, parseFixture, type FixtureTarget } from "./fixtures.ts";
import type { BoardEntry, Platform } from "./manifest.ts";
import { renderPngs, type RenderTarget } from "./render-shots.ts";
import { expectedShots, type Shot } from "./shots.ts";

/**
 * Design conformance: for every manifest state that has an implementation target and a fixture, renders the board state and
 * compares it with a screenshot of the implementation taken from the source matching the fixture kind (Gallery, e2e, ...).
 * Each state ends as one of four outcomes; the report is the machine-readable contract `check:affected`, CI and the manifest
 * status computation build on.
 */

/** Built-in share of differing pixels above which a state is over threshold; the manifest can replace it globally and per record. */
export const DEFAULT_CONFORMANCE_THRESHOLD = 0.02;

/** Version of the report shape; bump it on breaking changes so consumers can refuse reports they do not understand. */
export const CONFORMANCE_REPORT_VERSION = 1;

export const CONFORMANCE_OUTCOMES = [
  "pass",
  "over-threshold",
  "missing-implementation",
  "exception",
] as const;
export type ConformanceOutcome = (typeof CONFORMANCE_OUTCOMES)[number];

/** One board state x theme to capture from the implementation. */
export type ConformanceRequest = {
  board: Board;
  shot: Shot;
  fixture: FixtureTarget;
  platforms: Platform[];
};

export type ImplementationCapture =
  | { status: "captured"; png: Buffer }
  | { status: "missing"; reason: string };

/**
 * Takes implementation screenshots for one fixture kind. `capture` answers every request, in order; a state it cannot
 * capture is `missing` with a reason, never an error, so one unreachable state does not stop the others.
 */
export type ImplementationSource = {
  kind: FixtureTarget["kind"];
  /** Narrows the source to some fixtures of its kind (e.g. `manual:verify-web` but not `manual:verify-mobile`); default all. */
  accepts?: (fixture: FixtureTarget) => boolean;
  /**
   * The screenshots carry surroundings the board does not (Gallery frame, page background), so both images are cropped to
   * their content box before comparison; see `cropToContent`.
   */
  crop?: boolean;
  capture: (requests: ConformanceRequest[]) => Promise<ImplementationCapture[]>;
};

/** The source a fixture is captured from: the first one of its kind that accepts it, in registry order. */
export function selectSource(
  sources: readonly ImplementationSource[],
  fixture: FixtureTarget,
): ImplementationSource | undefined {
  return sources.find(
    (source) => source.kind === fixture.kind && (source.accepts?.(fixture) ?? true),
  );
}

/** Renders board states to PNGs, in order; the default is the deterministic `design:render` path at 2x. */
export type RenderBoards = (targets: RenderTarget[]) => Promise<Buffer[]>;

export type ConformanceDiff = {
  ratio: number;
  pixels: number;
  total: number;
  /** Sizes of the compared images, after any content crop. */
  boardSize: ImageSize;
  implementationSize: ImageSize;
  /** Content boxes the images were cropped to, for sources that crop; null when not cropped. */
  crop: { board: Rect | null; implementation: Rect | null } | null;
};

/** Repo-relative paths of the images written for one compared state. */
export type ConformanceImages = {
  board: string;
  implementation: string;
  diff: string;
  sideBySide: string;
};

export type ConformanceResult = {
  board: string;
  /** Board render file name, as `design:render` names it. */
  file: string;
  state: Record<string, string>;
  theme: string;
  fixture: string;
  /** Fixture kind, which picks the implementation screenshot source. */
  source: FixtureTarget["kind"];
  platforms: Platform[];
  /** Indexes of the manifest entries this state comes from. */
  entries: number[];
  status: ConformanceOutcome;
  threshold: number;
  diff: ConformanceDiff | null;
  images: ConformanceImages | null;
  /** Why the implementation screenshot is missing, or the reason of the exception covering the state. */
  reason: string | null;
};

export type ConformanceReport = {
  version: typeof CONFORMANCE_REPORT_VERSION;
  defaultThreshold: number;
  tolerance: number;
  /** Repo-relative output directory holding `report.json` and `<Board>/` images. */
  out: string;
  summary: { total: number } & Record<ConformanceOutcome, number>;
  results: ConformanceResult[];
};

export type ConformanceOptions = {
  boards: Board[];
  entries: BoardEntry[];
  /** Boards to check; empty means every board with eligible records. */
  boardNames: readonly string[];
  /** Platforms whose records are checked; absent means every platform. */
  platforms?: readonly Platform[];
  sources: ImplementationSource[];
  /** Absolute output directory. */
  out: string;
  render?: RenderBoards;
  defaultThreshold?: number;
};

type PlannedState = Omit<ConformanceResult, "status" | "diff" | "images" | "reason"> & {
  request: ConformanceRequest;
  exception: string | undefined;
  override: number | undefined;
};

const hasTarget = (entry: BoardEntry) =>
  entry.target.component !== undefined || entry.target.route !== undefined;

/** Eligible states: records with an implementation target and a parsable fixture, deduplicated across platforms. */
function planStates(options: ConformanceOptions): PlannedState[] {
  const byName = new Map(options.boards.map((board) => [board.name, board]));
  const planned = new Map<string, PlannedState>();
  options.entries.forEach((entry, index) => {
    if (entry.fixture === undefined || !hasTarget(entry)) return;
    if (options.boardNames.length > 0 && !options.boardNames.includes(entry.board)) return;
    if (options.platforms !== undefined && !options.platforms.includes(entry.platform)) return;
    const board = byName.get(entry.board);
    const parsed = parseFixture(entry.fixture);
    if (board === undefined || !parsed.ok) return;
    const fixture = formatFixture(parsed.target);
    for (const shot of expectedShots(board, [entry])) {
      const key = `${board.name}/${shot.file}/${fixture}`;
      const existing = planned.get(key);
      const threshold = entry.conformance?.threshold;
      const exception = coveringException(entry, shot)?.reason;
      if (existing) {
        if (!existing.platforms.includes(entry.platform)) existing.platforms.push(entry.platform);
        existing.entries.push(index);
        if (threshold !== undefined)
          existing.override = Math.min(existing.override ?? threshold, threshold);
        existing.exception ??= exception;
        continue;
      }
      const platforms = [entry.platform];
      planned.set(key, {
        board: board.name,
        file: shot.file,
        state: shot.state,
        theme: shot.theme,
        fixture,
        source: parsed.target.kind,
        platforms,
        entries: [index],
        threshold: 0,
        request: { board, shot, fixture: parsed.target, platforms },
        exception,
        override: threshold,
      });
    }
  });
  return [...planned.values()];
}

const keyOf = (target: RenderTarget) => `${target.board.name}/${target.shot.file}`;

/** The `design:render` pipeline, collected in memory in the order of `targets`. */
export function renderBoardPngs(root: string): RenderBoards {
  return async (targets) => {
    const pngs = new Map<string, Buffer>();
    await renderPngs(root, targets, (target, png) => pngs.set(keyOf(target), png));
    return targets.map((target) => pngs.get(keyOf(target))!);
  };
}

function write(path: string, png: Buffer) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, png);
}

/** Runs the comparison and writes `<out>/report.json` plus four images per compared state under `<out>/<Board>/`. */
export async function runConformance(
  root: string,
  options: ConformanceOptions,
): Promise<ConformanceReport> {
  const defaultThreshold = options.defaultThreshold ?? DEFAULT_CONFORMANCE_THRESHOLD;
  const render = options.render ?? renderBoardPngs(root);
  const planned = planStates(options);
  const results = new Map<PlannedState, ConformanceResult>();
  const finish = (
    state: PlannedState,
    outcome: Pick<ConformanceResult, "status" | "diff" | "images" | "reason">,
  ) => {
    const { request: _request, exception: _exception, override, ...rest } = state;
    results.set(state, { ...rest, threshold: override ?? defaultThreshold, ...outcome });
  };

  const toCapture = new Map<ImplementationSource, PlannedState[]>();
  for (const state of planned) {
    if (state.exception !== undefined) {
      finish(state, { status: "exception", diff: null, images: null, reason: state.exception });
      continue;
    }
    const source = selectSource(options.sources, state.request.fixture);
    if (source === undefined) {
      const subject = options.sources.some((candidate) => candidate.kind === state.source)
        ? state.fixture
        : state.source;
      finish(state, {
        status: "missing-implementation",
        diff: null,
        images: null,
        reason: `No implementation screenshot source for ${subject} fixtures yet`,
      });
      continue;
    }
    const list = toCapture.get(source) ?? [];
    list.push(state);
    toCapture.set(source, list);
  }

  const captured: { state: PlannedState; png: Buffer; crop: boolean }[] = [];
  for (const [source, states] of toCapture) {
    const captures = await source.capture(states.map((state) => state.request));
    states.forEach((state, index) => {
      const capture = captures[index] ?? {
        status: "missing",
        reason: `The ${source.kind} source returned no screenshot`,
      };
      if (capture.status === "captured")
        captured.push({ state, png: capture.png, crop: source.crop === true });
      else
        finish(state, {
          status: "missing-implementation",
          diff: null,
          images: null,
          reason: capture.reason,
        });
    });
  }

  const boardPngs =
    captured.length === 0
      ? []
      : await render(
          captured.map(({ state }) => ({ board: state.request.board, shot: state.request.shot })),
        );
  for (const [index, captureOf] of captured.entries()) {
    const { state } = captureOf;
    let boardPng = boardPngs[index]!;
    let png = captureOf.png;
    let crop: ConformanceDiff["crop"] = null;
    if (captureOf.crop) {
      const [board, implementation] = await Promise.all([
        cropToContent(boardPng),
        cropToContent(png),
      ]);
      boardPng = board.png;
      png = implementation.png;
      crop = { board: board.box, implementation: implementation.box };
    }
    const comparison = await compareImages(boardPng, png);
    const base = join(options.out, state.board, state.file.replace(/\.png$/, ""));
    const paths = {
      board: `${base}.board.png`,
      implementation: `${base}.implementation.png`,
      diff: `${base}.diff.png`,
      sideBySide: `${base}.compare.png`,
    };
    write(paths.board, boardPng);
    write(paths.implementation, png);
    write(paths.diff, comparison.highlight);
    write(paths.sideBySide, await sideBySide([boardPng, png, comparison.highlight]));
    const threshold = state.override ?? defaultThreshold;
    const { highlight: _highlight, ...diff } = comparison;
    finish(state, {
      status: comparison.ratio > threshold ? "over-threshold" : "pass",
      diff: { ...diff, crop },
      images: {
        board: relative(root, paths.board),
        implementation: relative(root, paths.implementation),
        diff: relative(root, paths.diff),
        sideBySide: relative(root, paths.sideBySide),
      },
      reason: null,
    });
  }

  const ordered = planned.map((state) => results.get(state)!);
  const summary = {
    total: ordered.length,
    pass: 0,
    "over-threshold": 0,
    "missing-implementation": 0,
    exception: 0,
  };
  for (const result of ordered) summary[result.status] += 1;
  const report: ConformanceReport = {
    version: CONFORMANCE_REPORT_VERSION,
    defaultThreshold,
    tolerance: PIXEL_TOLERANCE,
    out: relative(root, options.out),
    summary,
    results: ordered,
  };
  mkdirSync(options.out, { recursive: true });
  writeFileSync(join(options.out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}
