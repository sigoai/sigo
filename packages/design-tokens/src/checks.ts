/**
 * Pure check functions for `tokens:check`: take the token catalog and file contents, return a list of issues.
 * I/O (listing files, reading boards) lives in `scripts/generate.ts`; unit tests drive these with synthetic bad inputs.
 *
 * - mode-slots: every token has all six modes, any missing mode is `absent` with a reason, and `var(--x)` references resolve in the same mode.
 * - contrast: `fg` / `fg-*` must declare backing surfaces; declared tokens pass thresholds for every mode x backing surface.
 * - board-reference: every `var(--x)` in a board is a token, a board-local variable, or a concatenated token prefix.
 * - board-redefinition: boards do not locally redefine variables sharing a token name; legacy occurrences are tracked in the baseline and can only decrease.
 * - dangling: tokens unreferenced by shells, UI libraries, or boards fail unless listed in `RETAINED_TOKENS` with a reason.
 * - shell-reference: Tailwind color classes and `var(--x)` in the web shell point to tokens that actually exist in theme.css.
 * - deprecated-reference: occurrences of Web-deprecated tokens in the web shell do not exceed the baseline; legacy counts can only decrease.
 */
import type { TokenEntry } from "./catalog.ts";
import { composite, contrastRatio, type Rgba, withAlpha } from "./color.ts";
import { CONTRAST_MIN, type Surface } from "./contrast.ts";
import { isAbsent, isMode, MODES, type Mode, platformOf } from "./modes.ts";
import { type ColorTokenTable, tokenColor } from "./resolve.ts";

export type TokenCheck =
  | "mode-slots"
  | "contrast"
  | "board-reference"
  | "board-redefinition"
  | "dangling"
  | "shell-reference"
  | "deprecated-reference";

export interface TokenIssue {
  readonly check: TokenCheck;
  /** Token name (CSS name without `--`); undefined variables referenced by boards are also recorded here. */
  readonly token: string;
  /** Set mode when the issue occurs in a specific mode; omit when mode-independent (all modes). */
  readonly mode?: Mode;
  readonly message: string;
}

/** File content (repo-relative path + text). */
export interface SourceFile {
  readonly path: string;
  readonly content: string;
}

const VAR_REF = /var\(\s*--([\w-]+)/g;

export function varRefs(text: string): string[] {
  return [...text.matchAll(VAR_REF)].map((match) => match[1] ?? "");
}

export function issue(check: TokenCheck, token: string, message: string, mode?: Mode): TokenIssue {
  return mode === undefined ? { check, token, message } : { check, token, mode, message };
}

// -- Mode slots --

function hasAbsentReason(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("absent" in value)) return false;
  return typeof value.absent === "string" && value.absent.trim() !== "";
}

export function checkModeSlots(entries: readonly TokenEntry[]): TokenIssue[] {
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const issues: TokenIssue[] = [];
  const slot = (token: string, mode: Mode, message: string) =>
    issues.push(issue("mode-slots", token, `${token} 的 ${mode} 档${message}`, mode));

  for (const entry of entries) {
    const values = entry.values as Readonly<Record<string, unknown>>;
    for (const mode of MODES) {
      const value = values[mode];
      if (value === undefined) {
        slot(entry.name, mode, "缺槽：写字面量或 absent(原因)");
      } else if (typeof value === "string") {
        if (value.trim() === "") slot(entry.name, mode, "是空字面量");
        for (const ref of varRefs(value)) {
          const target = byName.get(ref);
          if (!target) slot(entry.name, mode, `引用了不存在的 token --${ref}`);
          else if (isAbsent(target.values[mode]))
            slot(entry.name, mode, `引用的 --${ref} 在该档 absent`);
        }
      } else if (!hasAbsentReason(value)) {
        slot(entry.name, mode, "是 absent 但没写原因");
      }
    }
    for (const key of Object.keys(values)) {
      if (!isMode(key)) {
        issues.push(issue("mode-slots", entry.name, `${entry.name} 写了未知的 mode ${key}`));
      }
    }
  }
  return issues;
}

// -- Contrast --

const FOREGROUND = /^fg(?:-|$)/;

/** Resolve a backing surface to an opaque color: composite surface tokens over surface-canvas (surfaces may be translucent); composite tint first for tinted surfaces. */
function surfaceColor(surface: Surface, mode: Mode, table: ColorTokenTable): Rgba | undefined {
  const base = tokenColor("surface-canvas", mode, table);
  if (!base) return undefined;
  if (typeof surface === "string") {
    const fill = tokenColor(surface, mode, table);
    return fill && composite(fill, base);
  }
  const over = tokenColor(surface.over, mode, table);
  const tint = tokenColor(surface.tint, mode, table);
  if (!over || !tint) return undefined;
  return composite(withAlpha(tint, surface.alpha ?? 1), composite(over, base));
}

function surfaceNames(surface: Surface): string[] {
  return typeof surface === "string" ? [surface] : [surface.tint, surface.over];
}

export function checkContrast(table: ColorTokenTable): TokenIssue[] {
  const issues: TokenIssue[] = [];
  for (const [name, token] of Object.entries(table)) {
    const requirement = token.contrast;
    if (!requirement) {
      if (FOREGROUND.test(name)) {
        issues.push(issue("contrast", name, `前景 token ${name} 没有声明承载面（contrast.on）`));
      }
      continue;
    }
    const unknown = requirement.on.flatMap(surfaceNames).filter((surface) => !(surface in table));
    if (unknown.length > 0) {
      issues.push(issue("contrast", name, `${name} 的承载面不是 token：${unknown.join("、")}`));
      continue;
    }
    for (const mode of MODES) {
      if (requirement.platform && requirement.platform !== platformOf(mode)) continue;
      const foreground = tokenColor(name, mode, table);
      if (!foreground) continue;
      const waived = requirement.contrastWaiver?.modes?.includes(mode) ?? false;
      const min =
        waived && requirement.contrastWaiver
          ? requirement.contrastWaiver.min
          : (requirement.min ?? CONTRAST_MIN[requirement.role ?? "text"]);
      for (const surface of requirement.on) {
        const background = surfaceColor(surface, mode, table);
        if (!background) continue;
        const ratio = contrastRatio(composite(foreground, background), background);
        if (ratio < min) {
          issues.push(
            issue(
              "contrast",
              name,
              `${mode} ${name} on ${JSON.stringify(surface)}: ${ratio.toFixed(2)} < ${min}`,
              mode,
            ),
          );
        }
      }
    }
  }
  return issues;
}

// -- Board redefinitions (baseline parsing) --

/** Board -> token name -> local definition count. Can only decrease. */
export type RedefinitionBaseline = Readonly<Record<string, Readonly<Record<string, number>>>>;

export type RedefinitionBaselineRead =
  | { readonly ok: true; readonly boards: RedefinitionBaseline }
  | { readonly ok: false; readonly problem: string };

/** Board name: filename without directory and `.dc.html`, matching the literal-colors baseline convention. */
export function boardName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.dc\.html$/, "");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate a "group -> token -> count" baseline file. */
export function parseRedefinitionBaseline(raw: unknown, key = "boards"): RedefinitionBaselineRead {
  if (!isRecord(raw) || !isRecord(raw[key])) {
    return { ok: false, problem: `要写成 { ${key}: { <分组>: { <token>: 处数 } } }` };
  }
  const boards: Record<string, Record<string, number>> = {};
  for (const [board, counts] of Object.entries(raw[key])) {
    if (!isRecord(counts)) return { ok: false, problem: `${key}.${board} 不是对象` };
    boards[board] = {};
    for (const [token, count] of Object.entries(counts)) {
      if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) {
        return { ok: false, problem: `${key}.${board}.${token} 要是正整数` };
      }
      boards[board][token] = count;
    }
  }
  return { ok: true, boards };
}

// -- Deprecated references --

export type DeprecatedTokens = Readonly<
  Record<string, { readonly replacement: string; readonly reason: string }>
>;

/** Count references per deprecated token in one file: CSS variables `--x` / `--color-x` and Tailwind utilities `<prefix>-x`. */
export function countDeprecatedReferences(
  source: SourceFile,
  deprecated: DeprecatedTokens,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const token of Object.keys(deprecated)) {
    const pattern = new RegExp(
      `(?<![\\w-])(?:--(?:color-)?|[a-z][\\w]*(?:-[\\w]+)*-)${escape(token)}(?![\\w-])`,
      "g",
    );
    const count = [...source.content.matchAll(pattern)].length;
    if (count > 0) counts[token] = count;
  }
  return counts;
}

/** Current deprecated-reference counts per file (used by `tokens:baseline` when tightening). */
export function currentDeprecatedReferences(
  sources: readonly SourceFile[],
  deprecated: DeprecatedTokens,
): RedefinitionBaseline {
  const files: Record<string, Record<string, number>> = {};
  for (const source of sources) {
    const counts = countDeprecatedReferences(source, deprecated);
    if (Object.keys(counts).length > 0) files[source.path] = counts;
  }
  return files;
}

export function checkDeprecatedReferences(
  sources: readonly SourceFile[],
  deprecated: DeprecatedTokens,
  baseline: RedefinitionBaseline,
): TokenIssue[] {
  const issues: TokenIssue[] = [];
  const current = currentDeprecatedReferences(sources, deprecated);
  for (const [path, counts] of Object.entries(current)) {
    const allowed = baseline[path] ?? {};
    for (const [token, count] of Object.entries(counts)) {
      const limit = allowed[token] ?? 0;
      if (count <= limit) continue;
      const { replacement, reason } = deprecated[token] ?? { replacement: "", reason: "" };
      issues.push(
        issue(
          "deprecated-reference",
          token,
          `${path} 引用了 Web 已废弃的 ${token}（${count} 处${limit > 0 ? `，基线只允许 ${limit} 处` : ""}）：改用 ${replacement}（${reason}）`,
        ),
      );
    }
  }
  for (const [path, allowed] of Object.entries(baseline)) {
    for (const [token, limit] of Object.entries(allowed)) {
      const count = current[path]?.[token] ?? 0;
      if (count < limit) {
        issues.push(
          issue(
            "deprecated-reference",
            token,
            `${path} 对 ${token} 的引用已减少到 ${count} 处，基线还记着 ${limit} 处：运行 pnpm tokens:baseline 收紧`,
          ),
        );
      }
    }
  }
  return issues;
}

export {
  checkBoardRedefinitions,
  checkBoardReferences,
  classifyBoardReferences,
  countBoardRedefinitions,
  shrinkRedefinitionBaseline,
} from "./checks-board.ts";
export type { BoardReferences } from "./checks-board.ts";
export { checkDanglingTokens, checkShellReferences } from "./checks-shell.ts";
