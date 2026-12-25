// A paste this long stands in the draft as `[Pasted text #1 +42 lines]`, like Claude Code's own field, and goes out
// in full. shortcut: thresholds picked by feel, not taken from Claude Code; tune if they feel off.
const COLLAPSE_CHARS = 800;
const COLLAPSE_LINES = 10;
const PASTED = /\[Pasted text #(\d+)[^\]]*\]/g;

/** Keeps a long paste in `pastes` and returns its stand-in; undefined for a short one. */
export function collapsed(text: string, pastes: Map<number, string>): string | undefined {
  const lines = text.split("\n").length;
  if (text.length <= COLLAPSE_CHARS && lines <= COLLAPSE_LINES) return undefined;
  const id = Math.max(0, ...pastes.keys()) + 1;
  pastes.set(id, text);
  return `[Pasted text #${id} ${lines > 1 ? `+${lines} lines` : `${text.length} chars`}]`;
}

/** The draft with every stand-in replaced by what was pasted. */
export function expanded(draft: string, pastes: ReadonlyMap<number, string>): string {
  return draft.replace(PASTED, (label, id) => pastes.get(Number(id)) ?? label);
}
