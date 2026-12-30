// When the list stands beside what is open, and how wide it is (rule T12, decision 0235). The window decides, not the
// device: an iPad window can have any size, and an iPhone Duo is a phone until it is opened.

/** From this width on, the list and an open page both have room. */
const SPLIT_MIN_WIDTH = 740;
/** An iPhone on its side is as wide, but so low that a terminal needs the whole of it. */
const SPLIT_MIN_HEIGHT = 480;
const LIST_WIDTH = 360;

export type SplitLayout = { split: false } | { split: true; sidebarWidth: number };

/** `fold`: an open iPhone Duo. The line between the two then lies on the fold. */
export function splitLayout(width: number, height: number, fold: boolean): SplitLayout {
  if (width < SPLIT_MIN_WIDTH || height < SPLIT_MIN_HEIGHT) return { split: false };
  return { split: true, sidebarWidth: fold ? Math.round(width / 2) : LIST_WIDTH };
}
