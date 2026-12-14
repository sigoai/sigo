// A paste this long stands in the draft as `[Pasted text #1 +42 lines]`, like Claude Code's own input, and goes out
// in full. shortcut: thresholds picked by feel, not taken from Claude Code; tune if they feel off.
export const PASTE_COLLAPSE_CHARS = 800;
export const PASTE_COLLAPSE_LINES = 10;
export const PASTED = /\[Pasted text #(\d+)[^\]]*\]/g;

/** The draft's stand-in for a long paste. */
export function pastedLabel(id: number, text: string): string {
  const lines = text.split("\n").length;
  return `[Pasted text #${id} ${lines > 1 ? `+${lines} lines` : `${text.length} chars`}]`;
}
