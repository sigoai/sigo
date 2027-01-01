// The one beat of the marks of all Bots that work, for Web and phone.

/**
 * The beat all Bots at work share (Decision 0269). Their dots close and open in the first 56% of it, then rest:
 * `BOT_BEAT_PICTURES` pictures forward and the same ones back, about 30 in a second.
 */
export const BOT_BEAT_MS = 3000;
export const BOT_BEAT_PICTURES = 26;

/** How long after the first row of a list the mark in `row` starts, in milliseconds. */
export function botBeatDelay(row: number): number {
  return Math.min(row, 7) * 70;
}
