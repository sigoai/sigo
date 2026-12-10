import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { BoardSource } from "./board-source.ts";
import { isBoardMetaProp, readDataProps, type Board } from "./boards.ts";
import type { DesignCheck } from "./check.ts";
import { hasExport } from "./exports.ts";
import { listAppFiles, listFiles } from "./files.ts";

// Mechanical checks for L2 component specs (`<component>.spec.md`): template fields complete, every shared-component board has a spec,
// the states listed in the spec match the board data-props, the Props mapping table covers all board attributes, and listed tokens exist in the design-tokens output.
// For the template and how to write one, see docs/design-system/component-spec-template.md.

/** Level-2 headings a spec must have, in template order. The literal names are matched when parsing spec files. */
export const SPEC_SECTIONS = [
  "Structure",
  "Variants",
  "States",
  "Props mapping",
  "Tokens",
  "Accessibility",
  "Do not",
] as const;

/** Specs for shared components that do not have a code component yet live here; move them next to the component when it is implemented. */
export const PENDING_SPEC_DIR = "docs/design-system/components";

/** design-tokens output: web theme.css and the three board stylesheets, with the same variable names. */
const TOKEN_SHEETS = [
  "packages/design-tokens/src/theme.css",
  "docs/design/sigo-desk.css",
  "docs/design/sigo-ios.css",
  "docs/design/sigo-android.css",
];

export type ComponentSpec = {
  /** Repo-relative path. */
  file: string;
  board: string | undefined;
  component: string | undefined;
  sections: Map<string, string>;
};

const isSpec = (name: string) => name.endsWith(".spec.md");

/** Specs next to components (under apps/<app>/src) and specs for components that are not implemented yet. */
export function findSpecs(root: string): string[] {
  return [...listAppFiles(root, isSpec), ...listFiles(root, PENDING_SPEC_DIR, isSpec)].toSorted();
}

/** Reads front matter (`key: value` lines) and splits the body into sections by level-2 headings. */
export function parseSpec(file: string, markdown: string): ComponentSpec {
  const meta = new Map<string, string>();
  let body = markdown;
  const front = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  if (front) {
    for (const line of front[1]!.split("\n")) {
      const match = /^([\w-]+):\s*(.*)$/.exec(line.trim());
      if (match) meta.set(match[1]!, match[2]!.trim());
    }
    body = markdown.slice(front[0].length);
  }
  const sections = new Map<string, string>();
  const parts = body.split(/^## +(.+)$/m);
  for (let index = 1; index < parts.length; index += 2) {
    sections.set(parts[index]!.trim(), parts[index + 1] ?? "");
  }
  return {
    file,
    board: meta.get("board") || undefined,
    component: meta.get("component") || undefined,
    sections,
  };
}

/** The name in a list item `- \`name\`: …` and the text after the colon. */
function listItems(section: string): { name: string; rest: string }[] {
  return [...section.matchAll(/^\s*[-*]\s+`([^`]+)`\s*[:：]?\s*(.*)$/gm)].map((match) => ({
    name: match[1]!,
    rest: match[2]!,
  }));
}

/** The backtick-wrapped name in the first table column (skips the header and separator rows). */
function tableFirstColumn(section: string): string[] {
  return section
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("|"))
    .flatMap((line) => {
      const cell = line.split("|")[1]?.trim() ?? "";
      const match = /^`([^`]+)`$/.exec(cell);
      return match ? [match[1]!] : [];
    });
}

function readTokens(root: string): Set<string> | undefined {
  const sheets = TOKEN_SHEETS.map((path) => join(root, path)).filter((path) => existsSync(path));
  if (sheets.length === 0) return undefined;
  const names = new Set<string>();
  for (const sheet of sheets) {
    for (const match of readFileSync(sheet, "utf8").matchAll(/--([a-z0-9-]+)\s*:/g)) {
      names.add(match[1]!);
    }
  }
  return names;
}

/** A token name in a spec maps to CSS variable `--name`; colors have another `--color-name` in theme.css. */
function tokenExists(tokens: Set<string>, name: string): boolean {
  return tokens.has(name) || tokens.has(`color-${name}`);
}

function boardProps(source: BoardSource): string[] {
  try {
    const props = readDataProps(source.html);
    if (typeof props !== "object" || props === null) return [];
    return Object.keys(props).filter((name) => !isBoardMetaProp(name));
  } catch {
    // Broken data-props are reported by the boards check; not repeated here.
    return [];
  }
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}

function checkSpec(
  root: string,
  spec: ComponentSpec,
  boards: Map<string, Board>,
  tokens: Set<string> | undefined,
  boardSource: (board: Board) => BoardSource,
): string[] {
  const problems: string[] = [];
  const at = spec.file;
  for (const section of SPEC_SECTIONS) {
    if (!spec.sections.has(section)) problems.push(`${at}: missing "## ${section}"`);
  }

  if (spec.component) {
    const [path = "", name = ""] = spec.component.split("#");
    const file = join(root, path);
    if (!name)
      problems.push(`${at}: component must be written as <repo-relative path>#<export name>`);
    else if (!existsSync(file)) problems.push(`${at}: component file ${path} does not exist`);
    else if (!hasExport(readFileSync(file, "utf8"), name))
      problems.push(`${at}: ${path} does not export ${name}`);
  } else if (!spec.file.startsWith(`${PENDING_SPEC_DIR}/`)) {
    problems.push(
      `${at}: a spec next to a component must set component: <repo-relative path>#<export name>`,
    );
  }

  const tokenSection = spec.sections.get("Tokens");
  if (tokenSection !== undefined && tokens) {
    const listed = listItems(tokenSection);
    if (listed.length === 0) problems.push(`${at}: "## Tokens" lists no tokens`);
    for (const { name } of listed) {
      if (!tokenExists(tokens, name)) problems.push(`${at}: token ${name} is not in design-tokens`);
    }
  }

  if (!spec.board) return problems;
  const board = boards.get(spec.board);
  if (!board) {
    problems.push(`${at}: board ${spec.board}.dc.html does not exist`);
    return problems;
  }

  const stateSection = spec.sections.get("States");
  if (stateSection !== undefined) {
    const listed = new Map(
      listItems(stateSection).map(({ name, rest }) => [
        name,
        rest
          .split(/\s+\/\s+/)
          .map((value) => value.replace(/[`（(].*$/, "").trim())
          .filter(Boolean),
      ]),
    );
    for (const axis of board.axes) {
      const values = listed.get(axis.name);
      if (!values) {
        problems.push(
          `${at}: "## States" is missing board state ${axis.name} (${axis.options.join(" / ")})`,
        );
      } else if (!sameSet(values, axis.options)) {
        problems.push(
          `${at}: state ${axis.name} is ${values.join(" / ")}, but the board has ${axis.options.join(" / ")}`,
        );
      }
    }
    const axes = new Set(board.axes.map((axis) => axis.name));
    for (const name of listed.keys()) {
      if (!axes.has(name))
        problems.push(`${at}: state ${name} is not a state attribute of board ${board.file}`);
    }
  }

  const propSection = spec.sections.get("Props mapping");
  if (propSection !== undefined) {
    const listed = new Set(tableFirstColumn(propSection));
    const props = boardProps(boardSource(board));
    for (const prop of props) {
      if (!listed.has(prop))
        problems.push(`${at}: "## Props mapping" is missing board attribute ${prop}`);
    }
    for (const prop of listed) {
      if (!props.includes(prop))
        problems.push(`${at}: ${prop} in Props mapping is not a board attribute`);
    }
  }
  return problems;
}

/** Component spec check: appended to DESIGN_CHECKS. */
export const componentSpecs: DesignCheck = {
  name: "component-specs",
  run: ({ root, boards, selectedBoards, boardSource }) => {
    const specs = findSpecs(root).map((file) =>
      parseSpec(file, readFileSync(join(root, file), "utf8")),
    );
    const byName = new Map(boards.map((board) => [board.name, board]));
    const tokens = readTokens(root);
    const activeSpecs = selectedBoards
      ? specs.filter((spec) => spec.board !== undefined && selectedBoards.has(spec.board))
      : specs;
    const problems = activeSpecs.flatMap((spec) =>
      checkSpec(root, spec, byName, tokens, boardSource),
    );
    const covered = new Set(specs.map((spec) => spec.board));
    for (const board of boards) {
      if (selectedBoards && !selectedBoards.has(board.name)) continue;
      if (board.group === "Shared components" && !covered.has(board.name)) {
        problems.push(
          `Shared components board ${board.file} has no component spec (write board: ${board.name} in a *.spec.md)`,
        );
      }
    }
    return problems;
  },
};
