import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { boardShapeNames, renderBoardStylesheets } from "../src/board.ts";
import { DEPRECATED_WEB_TOKENS, RETAINED_TOKENS, tokenCatalog } from "../src/catalog.ts";
import {
  boardName,
  checkBoardRedefinitions,
  checkBoardReferences,
  checkContrast,
  checkDanglingTokens,
  checkDeprecatedReferences,
  checkModeSlots,
  checkShellReferences,
  classifyBoardReferences,
  countBoardRedefinitions,
  currentDeprecatedReferences,
  parseRedefinitionBaseline,
  type RedefinitionBaseline,
  shrinkRedefinitionBaseline,
  type SourceFile,
  type TokenIssue,
} from "../src/checks.ts";
import { renderWebThemeCss } from "../src/css.ts";
import { renderDesktopThemeArtifact } from "../src/desktop.ts";
import { renderDtcgJson } from "../src/dtcg.ts";
import { renderMobileThemeArtifacts } from "../src/mobile.ts";
import { renderTokenReference } from "../src/reference.ts";
import { COLOR_TOKENS } from "../src/semantic.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = dirname(dirname(root));
const webThemeCss = renderWebThemeCss();
const targets = [
  { path: "packages/design-tokens/src/theme.css", content: webThemeCss },
  renderDesktopThemeArtifact(),
  ...renderMobileThemeArtifacts(),
  ...renderBoardStylesheets(),
  { path: "docs/design-system/tokens.md", content: renderTokenReference() },
  { path: "docs/design-system/tokens.dtcg.json", content: renderDtcgJson() },
];

/** Read workspace files by git pathspec: includes unignored new files and skips unstaged deleted files. */
function trackedFiles(pathspecs: readonly string[]): SourceFile[] {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate", "--", ...pathspecs],
    { cwd: repo, encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean)
    .filter((path) => existsSync(join(repo, path)))
    .map((path) => ({ path, content: readFileSync(join(repo, path), "utf8") }));
}

/** Generated artifacts, tests, and component Gallery are excluded from references: by construction they reference all tokens or components. */
const GENERATED_OR_TEST =
  /\.generated\.|\.test\.|^packages\/design-tokens\/|\/sigo-(?:desk|ios)\.css$|^apps\/web\/src\/gallery\/|^apps\/mobile\/src\/dev\//;

/** Legacy baseline for local token redefinitions in design boards (SIGO-129 review): must only shrink, tightened via `pnpm tokens:baseline`. */
const REDEFINITION_BASELINE_PATH = "docs/design/token-redefinitions.baseline.json";
const REDEFINITION_BASELINE_COMMENT =
  "Boards must not locally redefine design-token CSS variables (which override sigo-desk.css / sigo-ios.css / sigo-android.css). This file records legacy occurrences and may only shrink: run pnpm tokens:baseline after cleaning them up; do not add entries by hand.";

/** Legacy baseline for deprecated Web token references in web shells (SIGO-157): must only shrink, tightened via `pnpm tokens:baseline`. */
const DEPRECATED_BASELINE_PATH = "docs/design/deprecated-token-references.baseline.json";
const DEPRECATED_BASELINE_COMMENT =
  "Legacy counts of deprecated Web token references (DEPRECATED_WEB_TOKENS in packages/design-tokens/src/catalog.ts) in the Web / Desktop shell. Counts may only decrease: run pnpm tokens:baseline after migrating to replacement tokens; do not add entries by hand.";

function readCountBaseline(path: string, key: string): RedefinitionBaseline {
  let text: string;
  try {
    text = readFileSync(join(repo, path), "utf8");
  } catch {
    // Missing baseline file means zero legacy count.
    return {};
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${String(error)}`, { cause: error });
  }
  const read = parseRedefinitionBaseline(raw, key);
  if (!read.ok) throw new Error(`${path}: ${read.problem}`);
  return read.boards;
}

function writeIfChanged(relativePath: string, content: string): boolean {
  const fullPath = join(repo, relativePath);
  let previous = "";
  try {
    previous = readFileSync(fullPath, "utf8");
  } catch {
    // File does not exist yet.
  }
  if (previous === content) return false;
  writeFileSync(fullPath, content);
  return true;
}

const readRedefinitionBaseline = () => readCountBaseline(REDEFINITION_BASELINE_PATH, "boards");
const readDeprecatedBaseline = () => readCountBaseline(DEPRECATED_BASELINE_PATH, "files");

/** Web / desktop shell sources (including Gallery), excluding generated files, tests, docs, and vector assets. */
const webShellFiles = () =>
  trackedFiles(["apps/web/src", "apps/web/index.html", "apps/desktop/src"]).filter(
    (file) =>
      /\.(?:ts|tsx|js|jsx|css|html)$/.test(file.path) && !/\.generated\.|\.test\./.test(file.path),
  );

const boardFiles = () => trackedFiles(["docs/design/*.dc.html"]);

function runChecks(): TokenIssue[] {
  const entries = tokenCatalog();
  const boards = boardFiles();
  const sources = trackedFiles([
    "apps/web/src",
    "apps/web/index.html",
    "apps/desktop/src",
    "apps/mobile/src",
    "apps/mobile/tailwind.config.js",
    "docs/design/*.dc.html",
  ]).filter((file) => !GENERATED_OR_TEST.test(file.path));
  // Shell reference check scans Gallery too: Tailwind silently drops unknown class names in Gallery as well.
  const webShell = webShellFiles();
  const local = new Set(
    boards.flatMap((board) => classifyBoardReferences(board, entries, boardShapeNames()).local),
  );
  console.log(
    `Boards: ${boards.length}; board-local variables (non-token): ${[...local].sort().join(", ") || "none"}`,
  );
  return [
    ...checkModeSlots(entries),
    ...checkContrast(COLOR_TOKENS),
    ...checkBoardReferences(boards, entries, boardShapeNames()),
    ...checkBoardRedefinitions(boards, entries, readRedefinitionBaseline()),
    ...checkDanglingTokens(entries, sources, RETAINED_TOKENS),
    ...checkShellReferences(webShell, webThemeCss),
    ...checkDeprecatedReferences(webShell, DEPRECATED_WEB_TOKENS, readDeprecatedBaseline()),
  ];
}

if (process.argv.includes("--baseline")) {
  const entries = tokenCatalog();
  const current = Object.fromEntries(
    boardFiles().map((board) => [boardName(board.path), countBoardRedefinitions(board, entries)]),
  );
  const boards = shrinkRedefinitionBaseline(readRedefinitionBaseline(), current);
  const redefChanged = writeIfChanged(
    REDEFINITION_BASELINE_PATH,
    `${JSON.stringify({ $comment: REDEFINITION_BASELINE_COMMENT, boards }, null, 2)}\n`,
  );
  const total = Object.values(boards)
    .flatMap((counts) => Object.values(counts))
    .reduce((sum, count) => sum + count, 0);
  console.log(
    redefChanged
      ? `Tightened ${REDEFINITION_BASELINE_PATH}: ${total} legacy redefinitions remain.`
      : `${REDEFINITION_BASELINE_PATH} unchanged (${total} legacy redefinitions).`,
  );
  const files = shrinkRedefinitionBaseline(
    readDeprecatedBaseline(),
    currentDeprecatedReferences(webShellFiles(), DEPRECATED_WEB_TOKENS),
  );
  const depChanged = writeIfChanged(
    DEPRECATED_BASELINE_PATH,
    `${JSON.stringify({ $comment: DEPRECATED_BASELINE_COMMENT, files }, null, 2)}\n`,
  );
  const remaining = Object.values(files)
    .flatMap((counts) => Object.values(counts))
    .reduce((sum, count) => sum + count, 0);
  console.log(
    depChanged
      ? `Tightened ${DEPRECATED_BASELINE_PATH}: ${remaining} deprecated token references remain.`
      : `${DEPRECATED_BASELINE_PATH} unchanged (${remaining} deprecated token references).`,
  );
} else if (process.argv.includes("--check")) {
  const stale: string[] = [];
  for (const target of targets) {
    let actual = "";
    try {
      actual = readFileSync(join(repo, target.path), "utf8");
    } catch {
      // Treat missing file as out of sync.
    }
    if (actual !== target.content) stale.push(target.path);
  }
  const issues = runChecks();
  if (stale.length > 0) {
    console.error(
      `Generated artifacts are out of sync with token sources; run pnpm tokens:generate:\n${stale.join("\n")}`,
    );
  }
  if (issues.length > 0) {
    console.error(
      `Token check failed (${issues.length} issue(s)):\n${issues
        .map(
          (item) =>
            `[${item.check}] ${item.token}${item.mode ? ` @${item.mode}` : ""}: ${item.message}`,
        )
        .join("\n")}`,
    );
  }
  if (stale.length > 0 || issues.length > 0) process.exit(1);
  console.log(
    "Token artifacts are in sync; slots, contrast, board references, board redefinitions, dangling tokens, shell references, and deprecated references passed.",
  );
} else {
  for (const target of targets) {
    const path = join(repo, target.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, target.content);
    console.log(`Generated ${target.path}`);
  }
}
