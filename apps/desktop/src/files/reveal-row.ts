import type { ListRef } from "nsh";

/** Scrolls `list` only as far as row `index` needs, so a row that shows stays where it is. */
export async function revealRow(
  list: ListRef,
  index: number,
  rowHeight: number,
  /** How tall the list is, and whether it is still the one on screen, once it has answered. */
  now: { readonly height: () => number; readonly shown: () => boolean },
) {
  const top = await list.measureScrollPosition();
  if (!top || !now.shown()) return;
  const rowTop = (index - top.index) * rowHeight - top.offset;
  if (rowTop < 0) list.scrollToIndex({ index, animated: false });
  else if (rowTop + rowHeight > now.height()) {
    list.scrollToIndex({ index, animated: false, viewPosition: 1 });
  }
}
