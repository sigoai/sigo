// Font stack samples (SIGO-184): mixed CJK/Latin, emoji, Nerd Font, ligatures, TUI borders, and block elements.
// Shared between browser tests and side-by-side Ghostty screenshots (`node packages/terminal-renderer/scripts/font-samples.ts` prints text for Ghostty `cat`).
// Each sample sits at a fixed row and column so tests can sample pixels by cell coordinates.

const ESC = "\x1b[";

export const SAMPLE_COLS = 48;
export const SAMPLE_ROWS = 12;

/** Cell coordinates (column, row) for each sample. */
export const SAMPLE_AT = {
  /** Box top row: top-left corner at col 0, horizontal line across cols 1-20, top-right corner at col 21; vertical bars at cols 0 and 21 on rows 1-2. */
  boxTop: { col: 0, row: 0, width: 22 },
  boxBottom: { row: 3 },
  /** First CJK character occupies cols 0-1. */
  cjk: { col: 0, row: 4 },
  /** Emoji occupies cols 0-1. */
  emoji: { col: 0, row: 5 },
  /** Blue Powerline arrow after two blue-background cells (col 2). */
  powerline: { col: 2, row: 6 },
  /** `->` ligature at cols 0-1. */
  ligature: { col: 0, row: 7 },
  /** Row 8: block and braille characters across cols 0-6. */
  blocks: { col: 0, row: 8 },
} as const;

export function fontSampleLines(): string[] {
  const inner = " ".repeat(20);
  return [
    `┌${"─".repeat(20)}┐ 中英 Mixed 混排`,
    `│${inner}│ \u{e0a0} main \u{f015} \u{f07b}`,
    `│${inner}│ ${ESC}1mBold${ESC}0m ${ESC}3mItalic${ESC}0m`,
    `└${"─".repeat(20)}┘ ┬┼┤├┴`,
    "中文混排 Mixed 日本語 한국어 ok",
    "😀 🚀 👍 ❤️ ✅ 🇨🇳 end",
    `${ESC}44m  ${ESC}0;34m\u{e0b0}${ESC}0m ${ESC}42;30m main ${ESC}0;32m\u{e0b0}${ESC}0m \u{e0b2}\u{e0b6}\u{e0b4}`,
    "-> => != === <= >= :: /* */ www",
    "░▒▓█▀▄⣿ ▁▂▃▄▅▆▇ ▏▎▍▌▋▊▉",
    "╔══╦══╗ ╭──╮ ╱╲╳ ┄┈╌ ━┃┏┓",
    "╚══╩══╝ ╰──╯ ║ ╟─╢ e\u{301} n\u{303}",
  ];
}

/** Full-screen VT sequence: clear screen, home cursor, and emit lines. */
export function fontSampleScreen(): string {
  return `${ESC}2J${ESC}H${fontSampleLines().join("\r\n")}`;
}
