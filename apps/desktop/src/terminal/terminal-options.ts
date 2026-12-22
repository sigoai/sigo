/** Canonical terminal font size choices matching `DeskAppearance` and `DP-080` (10..20 px). */
export const TERMINAL_FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] as const;

/** Canonical bundled / system monospace font choices matching `DeskAppearance`. */
export const TERMINAL_FONT_FAMILIES = ["JetBrains Mono", "SF Mono", "Menlo", "Monaco"] as const;

/** Formats search status copy matching `TerminalSearch.dc.html`. */
export function formatSearchStatus(
  query: string,
  totalMatches: number,
  activeIndex: number,
): string {
  if (query.length === 0) {
    return "Search the current terminal's screen and loaded history";
  }
  if (totalMatches === 0) {
    return "No matches";
  }
  return `Item ${activeIndex} of ${totalMatches}`;
}
