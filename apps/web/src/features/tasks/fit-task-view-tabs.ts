/** Indexes of the tabs that fit: as many from the start as there is room for, and always the open one. */
export function fitTaskViewTabs({
  widths,
  openIndex,
  available,
  moreWidth,
  gap,
}: {
  readonly widths: readonly number[];
  readonly openIndex: number;
  readonly available: number;
  /** Room `More` takes as soon as one tab is left out. */
  readonly moreWidth: number;
  readonly gap: number;
}): readonly number[] {
  const all = widths.map((_, index) => index);
  const total = widths.reduce((sum, width) => sum + width + gap, 0);
  if (total <= available) return all;
  let room = available - moreWidth - gap - ((widths[openIndex] ?? 0) + gap);
  let full = false;
  return all.filter((index) => {
    if (index === openIndex) return true;
    room -= (widths[index] ?? 0) + gap;
    // Later tabs stay behind `More` even when they are short, so the order never has a hole.
    full ||= room < 0;
    return !full;
  });
}
