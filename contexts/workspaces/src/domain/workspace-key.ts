// Pure Workspace key and color helpers (design decision 0087). React-free; re-exported from `/contract`.

const WORKSPACE_KEY_PATTERN = /^[A-Z]{2,5}$/;
const MAX_KEY_LENGTH = 5;
const TILES = ["tile-1", "tile-2", "tile-3", "tile-4"] as const;

/** True when `key` is 2-5 uppercase ASCII letters. */
export function isValidWorkspaceKey(key: string): boolean {
  return WORKSPACE_KEY_PATTERN.test(key);
}

/** Uppercase ASCII letters of one word, with accents folded and everything else dropped. */
function letters(word: string): string {
  return word
    .normalize("NFKD")
    .replaceAll(/[^A-Za-z]/g, "")
    .toUpperCase();
}

/**
 * Suggests a Workspace key from a name: the initials of a 2-5 word name (first 5 initials beyond that), otherwise the first
 * 3 letters of a one-word name, ignoring non-letters. When that key is in `taken`, the next unused letter of the name is
 * appended; when nothing longer is free the base key is returned and the server reports the conflict.
 */
export function suggestWorkspaceKey(name: string, taken: ReadonlySet<string> = new Set()): string {
  const words = name
    .split(/\s+/)
    .map(letters)
    .filter((word) => word.length > 0);
  const first = words[0];
  if (!first) return "";
  const multi = words.length > 1;
  const base = multi
    ? words
        .slice(0, MAX_KEY_LENGTH)
        .map((word) => word[0])
        .join("")
    : first.slice(0, 3);
  if (!taken.has(base) || base.length >= MAX_KEY_LENGTH) return base;
  // Letters not already used by the base key, in name order: the rest of the first word, then the rest of the name.
  const rest = multi ? words.map((word) => word.slice(1)).join("") : first.slice(base.length);
  for (const letter of rest) {
    const candidate = base + letter;
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}

/** First Workspace tile tone none of `used` has; tone 1 when every tone is used. */
export function defaultWorkspaceColor(used: Iterable<string>): (typeof TILES)[number] {
  const seen = new Set(used);
  return TILES.find((tile) => !seen.has(tile)) ?? "tile-1";
}
