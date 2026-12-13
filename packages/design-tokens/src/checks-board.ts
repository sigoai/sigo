// Board reference, missing-variable, and local-redefinition checks for design-token boards.
import type { TokenEntry } from "./catalog.ts";
import {
  boardName,
  issue,
  varRefs,
  type RedefinitionBaseline,
  type SourceFile,
  type TokenIssue,
} from "./checks.ts";
import { isAbsent, MODES, platformOf, type Platform } from "./modes.ts";

// -- Board references --

const LOCAL_DEF = /(?<![\w-])--([\w-]+)\s*:/g;

/** Boards with `.sd-*` use web modes, `.si-*` use ios modes; otherwise check existence in any mode. */
function boardPlatform(content: string): Platform | undefined {
  if (/\bsd-(?:dark|light)\b/.test(content)) return "web";
  if (/\bsi-(?:dark|light)\b/.test(content)) return "ios";
  return undefined;
}

export interface BoardReferences {
  /** Referenced tokens (including concatenated prefixes such as `tile-`). */
  readonly tokens: readonly string[];
  /** Variables defined only locally on the board (such as `fill-grabber`), not tokens. */
  readonly local: readonly string[];
  /** Variables that are neither tokens nor defined on the board. */
  readonly missing: readonly string[];
  /** Board-local redefinitions of token names (`--fg: #fff`) that shadow generated stylesheet values. */
  readonly redefined: readonly string[];
}

export function classifyBoardReferences(
  board: SourceFile,
  entries: readonly TokenEntry[],
  sheetNames: readonly string[] = [],
): BoardReferences {
  const names = new Set([...entries.map((entry) => entry.name), ...sheetNames]);
  const defined = new Set([...board.content.matchAll(LOCAL_DEF)].map((match) => match[1] ?? ""));
  const refs = [...new Set(varRefs(board.content))].sort();
  const isToken = (ref: string) =>
    ref.endsWith("-") ? [...names].some((name) => name.startsWith(ref)) : names.has(ref);
  return {
    tokens: refs.filter(isToken),
    local: refs.filter((ref) => !isToken(ref) && defined.has(ref)),
    missing: refs.filter((ref) => !isToken(ref) && !defined.has(ref)),
    redefined: [...defined].filter((name) => names.has(name)).sort(),
  };
}

/** `sheetNames`: extra variables emitted by board stylesheets that are not color tokens (radii, fonts). */
export function checkBoardReferences(
  boards: readonly SourceFile[],
  entries: readonly TokenEntry[],
  sheetNames: readonly string[] = [],
): TokenIssue[] {
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const issues: TokenIssue[] = [];
  for (const board of boards) {
    const { tokens, missing, redefined } = classifyBoardReferences(board, entries, sheetNames);
    for (const ref of missing) {
      issues.push(
        issue(
          "board-reference",
          ref,
          `${board.path} 引用 var(--${ref})：不是 token，画板里也没有定义`,
        ),
      );
    }
    const platform = boardPlatform(board.content);
    if (!platform) continue;
    for (const ref of tokens) {
      const entry = byName.get(ref);
      if (!entry || redefined.includes(ref)) continue;
      for (const mode of MODES.filter((candidate) => platformOf(candidate) === platform)) {
        const value = entry.values[mode];
        if (isAbsent(value)) {
          issues.push(
            issue(
              "board-reference",
              ref,
              `${board.path} 引用 var(--${ref})，但它在 ${mode} 档 absent（${value.absent}）`,
              mode,
            ),
          );
        }
      }
    }
  }
  return issues;
}

// -- Board redefinitions --

export function countBoardRedefinitions(
  board: SourceFile,
  entries: readonly TokenEntry[],
): Record<string, number> {
  const names = new Set(entries.map((entry) => entry.name));
  const counts: Record<string, number> = {};
  for (const match of board.content.matchAll(LOCAL_DEF)) {
    const name = match[1] ?? "";
    if (names.has(name)) counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

export function checkBoardRedefinitions(
  boards: readonly SourceFile[],
  entries: readonly TokenEntry[],
  baseline: RedefinitionBaseline,
): TokenIssue[] {
  const issues: TokenIssue[] = [];
  const seen = new Set<string>();
  for (const board of boards) {
    const name = boardName(board.path);
    seen.add(name);
    const counts = countBoardRedefinitions(board, entries);
    const allowed = baseline[name] ?? {};
    for (const [token, count] of Object.entries(counts)) {
      const limit = allowed[token] ?? 0;
      if (count <= limit) continue;
      issues.push(
        issue(
          "board-redefinition",
          token,
          `${board.path} 在本地重新定义了 token --${token}（${count} 处${limit > 0 ? `，基线只允许 ${limit} 处` : ""}）：删掉本地定义，用生成样式表的值；画板确实要别的值时改 token 源`,
        ),
      );
    }
    for (const [token, limit] of Object.entries(allowed)) {
      const count = counts[token] ?? 0;
      if (count < limit) {
        issues.push(
          issue(
            "board-redefinition",
            token,
            `${board.path} 本地重定义的 --${token} 已减少到 ${count} 处，基线还记着 ${limit} 处：运行 pnpm tokens:baseline 收紧`,
          ),
        );
      }
    }
  }
  for (const [name, counts] of Object.entries(baseline)) {
    if (seen.has(name)) continue;
    for (const token of Object.keys(counts)) {
      issues.push(
        issue(
          "board-redefinition",
          token,
          `基线里的画板 ${name} 不存在：运行 pnpm tokens:baseline 收紧`,
        ),
      );
    }
  }
  return issues;
}

/** Tighten the baseline from current boards: take min(baseline, current) per entry, drop zeros; never relax. */
export function shrinkRedefinitionBaseline(
  baseline: RedefinitionBaseline,
  current: RedefinitionBaseline,
): RedefinitionBaseline {
  const boards: Record<string, Record<string, number>> = {};
  for (const [board, allowed] of Object.entries(baseline).toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const kept: Record<string, number> = {};
    for (const [token, count] of Object.entries(allowed).toSorted(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const now = Math.min(count, current[board]?.[token] ?? 0);
      if (now > 0) kept[token] = now;
    }
    if (Object.keys(kept).length > 0) boards[board] = kept;
  }
  return boards;
}
