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
import { isAbsent, isMode, MODES, type Mode, type Platform, platformOf } from "./modes.ts";
import { type ColorTokenTable, tokenColor } from "./resolve.ts";
import { elevationLevel } from "./rules.ts";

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

function varRefs(text: string): string[] {
  return [...text.matchAll(VAR_REF)].map((match) => match[1] ?? "");
}

function issue(check: TokenCheck, token: string, message: string, mode?: Mode): TokenIssue {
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

/**
 * Validate a "group -> token -> count" baseline file: defaults to `{ boards: { <board>: { <token>: positiveInt } } }`;
 * the deprecated-reference baseline sets `key = "files"` where groups are source paths.
 */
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

/** Count of local definitions per token name inside a single board. */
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

// -- Dangling tokens --

function camel(name: string): string {
  return name.replace(/-([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Reference forms of a token in source files: CSS variables `--x` / `--color-x`, Tailwind utilities `<prefix>-x`,
 * string literals `"x"`; shadows also match `shadow-<level>`; mobile also matches camelCase keys (`colors.fgMuted`, `.floating`,
 * destructuring `{ floating }`).
 * Bare English words (`line`, `accent`) do not count as references.
 */
function referencePatterns(entry: TokenEntry): { readonly any: RegExp; readonly mobile: RegExp } {
  const short = entry.kind === "shadow" ? elevationLevel(entry.name) : entry.name;
  const name = escape(entry.name);
  const forms = [
    `(?<![\\w-])(?:--(?:color-)?|[a-z][\\w]*(?:-[\\w]+)*-)${name}(?![\\w-])`,
    `["'\`]${name}["'\`]`,
    ...(entry.kind === "shadow" ? [`(?<![\\w-])shadow-${escape(short)}(?![\\w-])`] : []),
  ];
  const key = camel(short);
  const mobileForms = [
    ...forms,
    ...(key === short
      ? [`\\.${escape(key)}\\b`, `(?<=[{,]\\s*)${escape(key)}(?=\\s*[,}])`]
      : [`(?<![\\w$])\\.?${escape(key)}\\b`]),
  ];
  return { any: new RegExp(forms.join("|")), mobile: new RegExp(mobileForms.join("|")) };
}

export function checkDanglingTokens(
  entries: readonly TokenEntry[],
  sources: readonly SourceFile[],
  retained: Readonly<Record<string, string>>,
): TokenIssue[] {
  const byValue = new Set(
    entries.flatMap((entry) =>
      Object.values(entry.values).flatMap((value) =>
        typeof value === "string" ? varRefs(value) : [],
      ),
    ),
  );
  const issues: TokenIssue[] = [];
  for (const entry of entries) {
    const patterns = referencePatterns(entry);
    const used =
      byValue.has(entry.name) ||
      sources.some((source) =>
        (source.path.startsWith("apps/mobile/") ? patterns.mobile : patterns.any).test(
          source.content,
        ),
      );
    const reason = retained[entry.name];
    if (!used && reason === undefined) {
      issues.push(
        issue(
          "dangling",
          entry.name,
          `${entry.name} 没有被壳、组件库或画板引用：删掉，或在 RETAINED_TOKENS 写保留原因`,
        ),
      );
    } else if (used && reason !== undefined) {
      issues.push(
        issue(
          "dangling",
          entry.name,
          `${entry.name} 已有引用，删掉 RETAINED_TOKENS 里过期的保留原因`,
        ),
      );
    }
  }
  const names = new Set(entries.map((entry) => entry.name));
  for (const name of Object.keys(retained)) {
    if (!names.has(name)) {
      issues.push(issue("dangling", name, `RETAINED_TOKENS 写了不存在的 token ${name}`));
    }
  }
  return issues;
}

// -- Shell references --

/** Tailwind utility prefixes that take color values; directional variants like `border-t` are included. */
const COLOR_UTILITY = String.raw`text|bg|border(?:-[xytblrse])?|ring(?:-offset)?|outline|fill|stroke|divide|placeholder|decoration|caret|from|via|to|shadow`;

const UTILITY_CLASS = new RegExp(
  String.raw`(?<![\w$.\-/])(${COLOR_UTILITY})-([a-z0-9][a-z0-9-]*)(?![\w-])(?!\s*[:(])`,
  "g",
);

/** Non-color suffixes after color utility prefixes: widths, sizes, alignments, line styles, directions, keyword colors, etc. */
const NON_COLOR = new RegExp(
  "^(?:" +
    [
      String.raw`\d.*`,
      "px|xs|sm|md|lg|\\d?xl|none|inner|auto|full",
      "black|white|transparent|current|inherit",
      "left|center|right|justify|start|end|top|bottom",
      "wrap|nowrap|balance|pretty|ellipsis|clip",
      "solid|dashed|dotted|double|hidden|wavy|collapse|separate|inset|reverse",
      "offset(?:-.+)?|[xytblrse]",
      "cover|contain|fixed|local|scroll|no-repeat|repeat(?:-.+)?|(?:clip|origin|blend)-.+",
      "(?:linear|radial|conic|gradient)(?:-.+)?",
      "from-font",
    ].join("|") +
    ")$",
);

/** CSS variables defined in the shell: CSS declarations `--x:` and style object keys `"--x":`. */
const VAR_DEFINITION = /(?<![\w-])--([\w-]+)["'`]?\s*:/g;
const CSS_CLASS = /(?<![\w-])\.([a-z][\w-]*)/g;

/** Tailwind built-in theme variables not redeclared in theme.css. */
const TAILWIND_BUILTIN_VARS = new Set(["spacing"]);

/** Variable namespaces owned by design-tokens: token families and theme.css Tailwind theme variables. */
const TOKEN_NAMESPACE =
  /^(?:fg|surface|line|fill|status|accent|danger|tile|syntax|elevation|color|radius|shadow|ease|spacing|text|font|duration|z)(?:-|$)/;

/**
 * Tailwind color classes and `var(--x)` in the web shell (including UI library and Gallery) must point to variables present in theme.css.
 * Tailwind silently drops unknown classes, so leftover renames (`text-text-2`) can only be caught here.
 * Non-token namespace variables (`--radix-*`) and shell-defined variables or CSS classes are ignored.
 */
export function checkShellReferences(
  sources: readonly SourceFile[],
  themeCss: string,
): TokenIssue[] {
  const themeVars = new Set([
    ...TAILWIND_BUILTIN_VARS,
    ...[...themeCss.matchAll(VAR_DEFINITION)].map((match) => match[1] ?? ""),
  ]);
  const local = new Set(
    sources.flatMap((source) =>
      [...source.content.matchAll(VAR_DEFINITION)].map((match) => match[1] ?? ""),
    ),
  );
  const cssClasses = new Set(
    sources
      .filter((source) => source.path.endsWith(".css"))
      .flatMap((source) => [...source.content.matchAll(CSS_CLASS)].map((match) => match[1] ?? "")),
  );
  const colors = [...themeVars].flatMap((name) =>
    name.startsWith("color-") ? [name.slice("color-".length)] : [],
  );
  const isColor = (suffix: string) =>
    suffix.endsWith("-")
      ? colors.some((color) => color.startsWith(suffix))
      : colors.includes(suffix);
  const validClass = (utility: string, suffix: string) =>
    isColor(suffix) ||
    NON_COLOR.test(suffix) ||
    (utility === "text" && themeVars.has(`text-${suffix}`)) ||
    (utility === "shadow" && themeVars.has(`shadow-${suffix}`)) ||
    // Token names like `fill-hover` start with a utility prefix and are not utility classes when used as string literals.
    colors.includes(`${utility}-${suffix}`) ||
    cssClasses.has(`${utility}-${suffix}`);

  const issues: TokenIssue[] = [];
  for (const source of sources) {
    const seen = new Set<string>();
    const report = (token: string, message: string) => {
      if (seen.has(token)) return;
      seen.add(token);
      issues.push(issue("shell-reference", token, `${source.path} ${message}`));
    };
    for (const match of source.content.matchAll(UTILITY_CLASS)) {
      const [name, utility = "", suffix = ""] = match;
      if (!validClass(utility, suffix)) {
        report(name, `写了 ${name}：theme.css 里没有 --color-${suffix}，改用现有 token 类`);
      }
    }
    for (const ref of varRefs(source.content)) {
      if (TOKEN_NAMESPACE.test(ref) && !themeVars.has(ref) && !local.has(ref)) {
        report(`--${ref}`, `引用 var(--${ref})：theme.css 里没有这个变量`);
      }
    }
  }
  return issues;
}
