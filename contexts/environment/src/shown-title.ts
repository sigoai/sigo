const SPINNER = "\\u2800-\\u28ff·✢✳✶✻✽\\u25d0-\\u25d3";
const HAS_SPINNER_RE = new RegExp(`[${SPINNER}]`, "u");
const HAS_NON_SPINNER_RE = new RegExp(`[^\\s${SPINNER}]`, "u");
const SPINNER_TOKEN_RE = new RegExp(`^[${SPINNER}]+$`, "u");
const LEADING_SPINNER_RE = new RegExp(`^[\\s${SPINNER}]+`, "u");
const TRAILING_SPINNER_RE = new RegExp(`[\\s${SPINNER}]+$`, "u");

/** Codex blinks `[ ! ]` and `[ . ]` before `Action Required` every second while it waits on the user. */
const CODEX_ATTENTION_RE = /^\[ [!.] \] (?=Action Required)/u;

/** Antigravity CLI prepends `⚑ <N> needs you · ` (or `need you`) while waiting on the user. */
const ANTIGRAVITY_ATTENTION_RE = /^\u2691\s+\d+\s+needs?\s+you\s*\u00b7\s*(?=\S)/iu;

/** Antigravity CLI prepends `Antigravity CLI · ` (or `Antigravity · `) to summarized session titles. */
const ANTIGRAVITY_BRAND_PATTERNS: readonly RegExp[] = [
  /^antigravity cli(?::\s+|\s+[\u00b7|\-\u2013\u2014]\s+)/iu,
  /^antigravity\s+[\u00b7|\-\u2013\u2014]\s+/iu,
  /^agy\s+[\u00b7|]\s+/iu,
];

function stripLeadingSpinner(title: string): string {
  const rest = title.replace(LEADING_SPINNER_RE, "");
  const led = title.slice(0, title.length - rest.length);
  if (rest !== "" && HAS_SPINNER_RE.test(led) && /\s$/u.test(led)) return rest;
  return title;
}

function stripAntigravityBrandPrefix(title: string): string {
  for (const pattern of ANTIGRAVITY_BRAND_PATTERNS) {
    const match = pattern.exec(title);
    if (!match) continue;
    const rest = title.slice(match[0].length);
    if (HAS_NON_SPINNER_RE.test(rest)) return rest;
  }
  return title;
}

function stripLeadingOrPrefixedSpinner(title: string): string {
  const afterLeading = stripLeadingSpinner(title);
  if (afterLeading !== title) return afterLeading;
  const [prefix, frame, ...others] = title.split(" ");
  if (
    prefix !== undefined &&
    frame !== undefined &&
    prefix !== "" &&
    Array.from(prefix).length <= 3 &&
    !SPINNER_TOKEN_RE.test(prefix) &&
    SPINNER_TOKEN_RE.test(frame)
  ) {
    const tail = others.join(" ").trimStart();
    return tail ? `${prefix} ${tail}` : prefix;
  }
  return title;
}

/**
 * Strip leading, prefixed, and trailing agent spinner frames (braille dots, Claude Code stars,
 * and half-circles), Codex's blinking attention mark, and Antigravity's attention/brand prefixes,
 * while preserving bare spinner-only titles.
 */
export function shownTitle(title: string): string {
  const afterCodex = stripLeadingSpinner(title.replace(CODEX_ATTENTION_RE, ""));
  const afterAttention = stripLeadingSpinner(afterCodex.replace(ANTIGRAVITY_ATTENTION_RE, ""));
  const afterBrand = stripAntigravityBrandPrefix(afterAttention);
  const afterLeading = stripLeadingOrPrefixedSpinner(afterBrand);
  const trimmed = afterLeading.replace(TRAILING_SPINNER_RE, "");
  const trailed = afterLeading.slice(trimmed.length);
  if (trimmed !== "" && HAS_SPINNER_RE.test(trailed) && /^\s/u.test(trailed)) {
    return trimmed;
  }
  return afterLeading;
}
