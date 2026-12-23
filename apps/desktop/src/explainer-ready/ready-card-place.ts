/** Room to the sides and the bottom of the pane (`DeskExplainerReader`, view `ready`). */
export const READY_CARD_INSET = 12;

/** With less width than this the text needs the room of the picture. */
export const READY_CARD_PICTURE_MIN_WIDTH = 460;

export interface ReadyCardRoom {
  readonly paneHeight: number;
  readonly cardHeight: number;
  /** The line with the cursor, from the top of the pane. */
  readonly cursorTop: number;
  readonly cursorBottom: number;
}

/**
 * Distance of the card from the bottom of the pane, or `null` when it fits nowhere. The line people
 * type on stays free, and so does one line on each side of it, where agents draw their input box.
 */
export function readyCardBottom(room: ReadyCardRoom): number | null {
  const line = room.cursorBottom - room.cursorTop;
  const free = room.paneHeight - READY_CARD_INSET - room.cardHeight;
  if (free >= room.cursorBottom + line) return READY_CARD_INSET;
  const above = room.cursorTop - line;
  if (above - room.cardHeight >= READY_CARD_INSET) return room.paneHeight - above;
  return null;
}
