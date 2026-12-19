// Manifest, coverage, conformance status, target, and fixture checks for design:check.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readBoards } from "../boards.ts";
import {
  CONFORMANCE_RECORD_PATH,
  computeStatuses,
  readConformanceRecord,
  staleResults,
} from "../conformance-status.ts";
import { exceptionProblems } from "../exceptions.ts";
import { hasExport } from "../exports.ts";
import { listAppFiles } from "../files.ts";
import { parseFixture, readFixtureSources, validateFixture } from "../fixtures.ts";
import { readManifest, stateValues } from "../manifest.ts";
import { isSelected, type DesignCheck } from "./types.ts";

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
          `${at}: status is ${entry.status}, fixture must point to an implementation screenshot source (gallery: / mobile-gallery: / desktop-native: / e2e: / manual:)`,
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

export const MANIFEST_CHECKS: DesignCheck[] = [
  boardsReadable,
  manifestSchema,
  boardCoverage,
  exceptionsValid,
  computedStatuses,
  targetsExist,
  fixturesExist,
];
