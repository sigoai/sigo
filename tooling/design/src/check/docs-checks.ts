// README generated-block and exported spec.md sync checks for design:check.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  GENERATED_SECTIONS,
  README_PATH,
  markers,
  readSection,
  renderSections,
} from "../generate.ts";
import { EXPORT_DIR, specPath } from "../shots.ts";
import { recordedHash, renderBoardSpec } from "../spec.ts";
import { isSelected, type DesignCheck } from "./types.ts";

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

export const DOCS_CHECKS: DesignCheck[] = [readmeInSync, specsInSync];
