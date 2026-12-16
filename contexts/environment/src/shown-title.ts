const SPINNER = "\\u2800-\\u28ff·✢✳✶✻✽\\u25d0-\\u25d3";
const HAS_SPINNER_RE = new RegExp(`[${SPINNER}]`, "u");
const SPINNER_TOKEN_RE = new RegExp(`^[${SPINNER}]+$`, "u");
const LEADING_SPINNER_RE = new RegExp(`^[\\s${SPINNER}]+`, "u");
const TRAILING_SPINNER_RE = new RegExp(`[\\s${SPINNER}]+$`, "u");

function stripLeadingOrPrefixedSpinner(title: string): string {
  const rest = title.replace(LEADING_SPINNER_RE, "");
  const led = title.slice(0, title.length - rest.length);
  if (rest !== "" && HAS_SPINNER_RE.test(led) && /\s$/u.test(led)) return rest;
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

/** Codex blinks `[ ! ]` and `[ . ]` before `Action Required` every second while it waits on the user. */
const CODEX_ATTENTION_RE = /^\[ [!.] \] (?=Action Required)/u;

/**
 * Strip leading, prefixed, and trailing agent spinner frames (braille dots, Claude Code stars,
 * and half-circles) and Codex's blinking attention mark, while preserving bare spinner-only titles.
 */
export function shownTitle(title: string): string {
  const afterLeading = stripLeadingOrPrefixedSpinner(title.replace(CODEX_ATTENTION_RE, ""));
  const trimmed = afterLeading.replace(TRAILING_SPINNER_RE, "");
  const trailed = afterLeading.slice(trimmed.length);
  if (trimmed !== "" && HAS_SPINNER_RE.test(trailed) && /^\s/u.test(trailed)) {
    return trimmed;
  }
  return afterLeading;
}
