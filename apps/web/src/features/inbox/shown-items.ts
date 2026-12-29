/** Something the first page shows, as it is now. */
export interface Candidate<T> {
  /** Tells it from everything else that was ever shown. */
  readonly id: string;
  readonly value: T;
}

export interface ShownItem<T> extends Candidate<T> {
  /** It no longer waits. The value is the last one that was known. */
  readonly gone: boolean;
}

/**
 * What the page shows next. Everything keeps the place where it was first shown, so that no button
 * moves under the pointer; what is new comes last. The same list comes back when nothing changed.
 */
export function keepPlaces<T>(
  shown: readonly ShownItem<T>[],
  now: readonly Candidate<T>[],
  /** Whether a shown value and a current one are the same thing, whatever changed in it. */
  same: (before: T, after: T) => boolean,
  /** Whether something that no longer waits still says how it ended. */
  stays: (value: T) => boolean,
): readonly ShownItem<T>[] {
  const fresh = new Set(now);
  let changed = false;
  const next = shown.flatMap((item): readonly ShownItem<T>[] => {
    const current = [...fresh].find(({ value }) => same(item.value, value));
    if (current) {
      fresh.delete(current);
      if (!item.gone && JSON.stringify(item.value) === JSON.stringify(current.value)) return [item];
      changed = true;
      return [{ id: item.id, value: current.value, gone: false }];
    }
    if (stays(item.value)) {
      if (item.gone) return [item];
      changed = true;
      return [{ ...item, gone: true }];
    }
    changed = true;
    return [];
  });
  if (!changed && fresh.size === 0) return shown;
  const result = [...next];
  for (const { id, value } of fresh) {
    // An item that turned into something else keeps the name it came with.
    let free = id;
    while (result.some((item) => item.id === free)) free += "+";
    result.push({ id: free, value, gone: false });
  }
  return result;
}
