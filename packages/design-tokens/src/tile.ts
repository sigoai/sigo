// Four-color assignment for Space monogram tiles: shared between web and mobile so the same Space gets the same color on desktop and mobile.

/** Four tile-n slots (green / cyan / pink / amber). */
export type InitialTileTone = 1 | 2 | 3 | 4;

/** Deterministic default color by name: accumulate code points base-31 and modulo 4 so identical names always match. */
export function initialTileTone(name: string): InitialTileTone {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return ((hash % 4) + 1) as InitialTileTone;
}
