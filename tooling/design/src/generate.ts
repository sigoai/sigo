import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { readBoardSource } from "./board-source.ts";
import { BOARD_GROUPS, DESIGN_DIR, readBoards, type Board } from "./boards.ts";
import {
  CONFORMANCE_RECORD_PATH,
  computeStatuses,
  readConformanceRecord,
  staleResults,
  withComputedStatuses,
  writeConformanceRecord,
  type ConformanceRecord,
} from "./conformance-status.ts";
import {
  MANIFEST_PATH,
  readManifest,
  stateValues,
  type BoardEntry,
  type Manifest,
  type Platform,
  type Status,
} from "./manifest.ts";
import { EXPORT_DIR, specPath } from "./shots.ts";
import { renderBoardSpec } from "./spec.ts";

export const README_PATH = `${DESIGN_DIR}/README.md`;

/** Generated blocks in the README, produced from the manifest; do not hand-edit what is between the markers. */
export const GENERATED_SECTIONS = ["boards", "exceptions"] as const;
export type GeneratedSection = (typeof GENERATED_SECTIONS)[number];

const NOTICE = `<!-- Generated, do not edit by hand: edit ${MANIFEST_PATH} (statuses come from ${CONFORMANCE_RECORD_PATH}) and run pnpm design:generate -->`;

const PLATFORM_LABEL: Record<Platform, string> = {
  desktop: "Desktop",
  web: "Web",
  ios: "iOS",
  ipad: "iPad",
  android: "Android",
};

const STATUS_LABEL: Record<Status, string> = {
  implemented: "implemented",
  partial: "partial",
  "not-started": "not started",
};

export const markers = (section: GeneratedSection) => ({
  start: `<!-- design:${section}:start -->`,
  end: `<!-- design:${section}:end -->`,
});

function boardLink(board: Board) {
  return `[${board.title}](./${board.file})`;
}

function stateLabel(state: Record<string, string>): string {
  const pairs = Object.entries(state).map(
    ([axis, value]) => `${axis}=${stateValues(value).join(" / ")}`,
  );
  return pairs.length > 0 ? pairs.join(", ") : "—";
}

function targetLabel(entry: BoardEntry): string {
  const parts: string[] = [];
  if (entry.target.component) {
    const [path = "", name = ""] = entry.target.component.split("#");
    parts.push(`[${name}](${relative(DESIGN_DIR, path)})`);
  }
  if (entry.target.route) parts.push(`route \`${entry.target.route}\``);
  if (entry.fixture) parts.push(`fixture \`${entry.fixture}\``);
  return parts.length > 0 ? parts.join(", ") : "—";
}

function entriesByBoard(manifest: Manifest): Map<string, BoardEntry[]> {
  const byBoard = new Map<string, BoardEntry[]>();
  for (const entry of manifest.entries) {
    byBoard.set(entry.board, [...(byBoard.get(entry.board) ?? []), entry]);
  }
  return byBoard;
}

function renderBoards(boards: Board[], manifest: Manifest, record: ConformanceRecord): string {
  const byName = new Map(boards.map((board) => [board.name, board]));
  const byBoard = entriesByBoard(manifest);
  const computed = computeStatuses(boards, manifest, record);
  const indexes = new Map(manifest.entries.map((entry, index) => [entry, index]));
  const count = (status: Status) =>
    manifest.entries.filter((entry) => entry.status === status).length;
  const coverage = (Object.keys(STATUS_LABEL) as Status[])
    .map((status) => `${STATUS_LABEL[status]} ${count(status)}`)
    .join(", ");
  const blocks: string[] = [
    "The state column lists the switchable `data-props` attributes of the board, other than `theme`; `a / b` means the record holds for several values.",
    `The implementation column is computed from the recorded conformance results (\`conformance <passing>/<states>\`, exceptions left out): implemented when every state passes, partial otherwise. Records without any compared state keep their hand-maintained status until their first result.`,
    `Coverage: ${byBoard.size} boards, ${manifest.entries.length} records, ${coverage}; ${computed.size} computed from conformance, ${manifest.entries.length - computed.size} hand-maintained.`,
  ];
  for (const group of BOARD_GROUPS) {
    const rows: string[] = [];
    for (const [name, entries] of byBoard) {
      const board = byName.get(name);
      if (board?.group !== group) continue;
      entries.forEach((entry, index) => {
        const result = computed.get(indexes.get(entry)!);
        const measured = result ? ` · conformance ${result.pass}/${result.states}` : "";
        const exceptions = entry.exceptions?.length ?? 0;
        const noted = exceptions > 0 ? ` · exceptions ${exceptions}` : "";
        rows.push(
          `| ${index === 0 ? boardLink(board) : ""} | ${stateLabel(entry.state)} | ${PLATFORM_LABEL[entry.platform]} | ${targetLabel(entry)} | ${STATUS_LABEL[entry.status]}${measured}${noted} |`,
        );
      });
    }
    if (rows.length === 0) continue;
    blocks.push(
      `### ${group}`,
      [
        "| Board | State | Platform | Landing point | Implementation |",
        "| --- | --- | --- | --- | --- |",
        ...rows,
      ].join("\n"),
    );
  }
  return blocks.join("\n\n");
}

function renderExceptions(boards: Board[], manifest: Manifest): string {
  const byName = new Map(boards.map((board) => [board.name, board]));
  const blocks: string[] = [
    "Exceptions are recorded in one place only, in the manifest: each says how the implementation differs, gives the reason, and names the board state it covers; `pnpm design:check` rejects exceptions without a reason or with a state the board does not have. `pnpm design:conformance` reports covered states as exceptions instead of comparing them. When the same exception applies to several platforms or states, it is merged into one line.",
  ];
  for (const [name, entries] of entriesByBoard(manifest)) {
    // Merge identical exceptions (same what + reason + ticket) and list the applicable scopes in parentheses.
    const merged = new Map<
      string,
      { line: string; ticket: string | undefined; scopes: string[] }
    >();
    for (const entry of entries) {
      for (const exception of entry.exceptions ?? []) {
        const scope =
          Object.keys(exception.state).length > 0
            ? `${PLATFORM_LABEL[entry.platform]} ${stateLabel(exception.state)}`
            : PLATFORM_LABEL[entry.platform];
        const key = `${exception.what}\0${exception.reason}\0${exception.ticket ?? ""}`;
        const item = merged.get(key) ?? {
          line: `${exception.what}. Reason: ${exception.reason}`,
          ticket: exception.ticket,
          scopes: [],
        };
        if (!item.scopes.includes(scope)) item.scopes.push(scope);
        merged.set(key, item);
      }
    }
    if (merged.size === 0) continue;
    const board = byName.get(name);
    const lines = [...merged.values()].map(
      (item) =>
        `- ${item.line} (${[...(item.ticket ? [item.ticket] : []), item.scopes.join(", ")].join(" · ")})`,
    );
    blocks.push(`### ${board ? board.title : name} (${name})`, lines.join("\n"));
  }
  return blocks.join("\n\n");
}

export function renderSections(
  boards: Board[],
  manifest: Manifest,
  record: ConformanceRecord,
): Record<GeneratedSection, string> {
  return {
    boards: renderBoards(boards, manifest, record),
    exceptions: renderExceptions(boards, manifest),
  };
}

/** Returns the body of a generated block in the README; returns undefined when the markers are missing. */
export function readSection(readme: string, section: GeneratedSection): string | undefined {
  const { start, end } = markers(section);
  const from = readme.indexOf(start);
  const to = readme.indexOf(end);
  if (from === -1 || to === -1 || to < from) return undefined;
  return readme.slice(from + start.length, to);
}

function replaceSection(readme: string, section: GeneratedSection, body: string): string {
  const { start, end } = markers(section);
  const current = readSection(readme, section);
  if (current === undefined) {
    throw new Error(`${README_PATH} is missing generated block marker ${start} … ${end}`);
  }
  return readme.replace(`${start}${current}${end}`, `${start}\n${NOTICE}\n\n${body}\n\n${end}`);
}

/** Rewrites `<Board>.spec.md` for each board, and deletes old specs whose boards no longer exist. */
export function exportSpecs(root: string, boards: Board[], manifest: Manifest): void {
  mkdirSync(join(root, EXPORT_DIR), { recursive: true });
  for (const board of boards) {
    const spec = renderBoardSpec(board, readBoardSource(root, board.file), manifest.entries);
    writeFileSync(join(root, specPath(board.name)), spec);
  }
  const names = new Set(boards.map((board) => board.name));
  for (const file of readdirSync(join(root, EXPORT_DIR))) {
    if (file.endsWith(".spec.md") && !names.has(file.slice(0, -".spec.md".length))) {
      rmSync(join(root, EXPORT_DIR, file));
    }
  }
}

/**
 * Applies the recorded conformance results to the manifest: drops results that no longer match a compared state and
 * writes each computed status into the manifest. Records without compared results keep their status. Returns the
 * manifest as written.
 */
function applyConformance(
  root: string,
  boards: Board[],
  manifest: Manifest,
): {
  manifest: Manifest;
  record: ConformanceRecord;
} {
  const read = readConformanceRecord(root);
  if (!read.ok) throw new Error(read.problems.join("\n"));
  let record = read.record;
  const stale = new Set(staleResults(boards, manifest, record));
  if (stale.size > 0) {
    record = { ...record, results: record.results.filter((result) => !stale.has(result)) };
    writeConformanceRecord(root, record);
  }
  const updated = withComputedStatuses(boards, manifest, record);
  if (updated.entries.some((entry, index) => entry !== manifest.entries[index])) {
    writeFileSync(join(root, MANIFEST_PATH), `${JSON.stringify(updated, null, 2)}\n`);
  }
  return { manifest: updated, record };
}

/**
 * Writes conformance-computed statuses into the manifest, rewrites the README generated blocks from it, and re-exports
 * every spec.md from the board sources. When `format` points to the oxfmt executable, it also formats, so table alignment
 * matches `pnpm format:check` (the check compares content with alignment whitespace removed).
 */
export function generateDesign(root: string, { format }: { format?: string } = {}): void {
  const read = readManifest(root);
  if (!read.ok) throw new Error(read.problems.join("\n"));
  const { boards } = readBoards(root);
  const { manifest, record } = applyConformance(root, boards, read.manifest);
  const sections = renderSections(boards, manifest, record);
  const path = join(root, README_PATH);
  let readme = readFileSync(path, "utf8");
  for (const section of GENERATED_SECTIONS) {
    readme = replaceSection(readme, section, sections[section]);
  }
  writeFileSync(path, readme);
  exportSpecs(root, boards, manifest);
  if (format && existsSync(format)) {
    const result = spawnSync(format, [path], { cwd: root, stdio: "inherit" });
    if (result.status !== 0) throw new Error(`oxfmt failed to format ${README_PATH}`);
  }
}
