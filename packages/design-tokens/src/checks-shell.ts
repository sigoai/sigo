// Dangling-token and shell-reference checks for generated token stylesheets.
import type { TokenEntry } from "./catalog.ts";
import { issue, varRefs, type SourceFile, type TokenIssue } from "./checks.ts";
import { elevationLevel } from "./rules.ts";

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

// An arbitrary value (`border-t-[0.5px]`) is never a token reference, so a suffix followed by `[` is not a match.
// Neither is an SVG attribute (`fill-opacity=".4"`), which `=` follows.
const UTILITY_CLASS = new RegExp(
  String.raw`(?<![\w$.\-/])(${COLOR_UTILITY})-([a-z0-9][a-z0-9-]*)(?![\w[-])(?!\s*[:(=])`,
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
      // `box-sizing: border-box`
      "box",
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
